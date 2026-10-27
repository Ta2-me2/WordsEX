import {
	type DictBundle,
	type DictEntry,
	type DictReader,
	lookup,
} from "../core/dictionary";
import type { FormRow, WordsDb } from "./schema";

const META_KEY = "dictionary";
const CHUNK = 5_000;

/**
 * Словарь из файла расширения — в IndexedDB, если там другая версия или его ещё нет (SPEC §5).
 * Одна транзакция: фон, убитый посреди загрузки, не оставит половину словаря с записью о версии —
 * при следующем старте загрузка пойдёт заново. Вернёт `true`, если загружал.
 */
export async function ensureDictionary(
	db: WordsDb,
	version: string,
	load: () => Promise<DictBundle>,
	now = Date.now,
): Promise<boolean> {
	if ((await db.meta.get(META_KEY))?.version === version) return false;
	const bundle = await load();
	const entries: DictEntry[] = Object.entries(bundle.lemmas).map(
		([lemma, entry]) => ({ lemma, ...entry }),
	);
	const forms: FormRow[] = Object.entries(bundle.forms).map(
		([form, lemmas]) => ({ form, lemmas }),
	);
	await db.transaction("rw", db.dictionary, db.forms, db.meta, async () => {
		await db.dictionary.clear();
		await db.forms.clear();
		for (let i = 0; i < entries.length; i += CHUNK)
			await db.dictionary.bulkPut(entries.slice(i, i + CHUNK));
		for (let i = 0; i < forms.length; i += CHUNK)
			await db.forms.bulkPut(forms.slice(i, i + CHUNK));
		await db.meta.put({
			key: META_KEY,
			version,
			loadedAt: now(),
			rows: entries.length + forms.length,
		});
	});
	return true;
}

export function dictionaryReader(db: WordsDb): DictReader {
	return {
		entries: (lemmas) => db.dictionary.bulkGet(lemmas),
		lemmasOfForm: async (form) => (await db.forms.get(form))?.lemmas ?? [],
	};
}

/** Статьи словаря для слова реплики: `ran` → run. Неизвестное — `[]`. */
export const lookupWord = (db: WordsDb, token: string) =>
	lookup(dictionaryReader(db), token);
