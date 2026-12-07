import Dexie from "dexie";
import {
	type DictBundle,
	type DictEntry,
	type DictReader,
	lookup,
} from "../core/dictionary";
import type { LangCode } from "../core/languages";
import type { FormRow, LangFormRow, LangLemmaRow, WordsDb } from "./schema";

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

// Словари других языков (Я6, DECISIONS п. 283). Строка на статью, как у английского, — это сотни
// тысяч строк: немецкий писался 30 с, финский — 83 (замер Я6a). Поэтому статьи и формы лежат
// корзинами по хешу ключа: 4 096 и 8 192 строк на язык, в строке — десятки статей или форм.
// Версия — `meta["dictionary:<язык>"]`.

/** Корзин статей и форм на язык. Поменять — новая версия схемы: корзины считаются заново. */
export const LEMMA_BUCKETS = 4096;
export const FORM_BUCKETS = 8192;
// Корзин в одном `bulkPut`: прогресс шагами по ~4 %.
const BUCKET_CHUNK = 512;

/** Корзина ключа: FNV-1a по кодам UTF-16. */
export function bucketOf(key: string, buckets: number): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < key.length; i++) {
		h ^= key.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return (h >>> 0) % buckets;
}

/** Запись `meta` словаря языка. */
export const langMetaKey = (lang: LangCode) => `${META_KEY}:${lang}`;

const range = (lang: LangCode) =>
	[
		[lang, Dexie.minKey],
		[lang, Dexie.maxKey],
	] as const;

/** Загруженная версия словаря языка; нет — `undefined`. */
export async function langDictionaryVersion(
	db: WordsDb,
	lang: LangCode,
): Promise<string | undefined> {
	return (await db.meta.get(langMetaKey(lang)))?.version;
}

async function clearLang(db: WordsDb, lang: LangCode) {
	const [from, to] = range(lang);
	await db.meta.delete(langMetaKey(lang));
	await db.langLemmas
		.where("[lang+bucket]")
		.between(from, to, true, true)
		.delete();
	await db.langForms
		.where("[lang+bucket]")
		.between(from, to, true, true)
		.delete();
}

/** Статьи и формы языка и запись о версии — из базы, одной транзакцией. */
export function removeLangDictionary(db: WordsDb, lang: LangCode) {
	return db.transaction("rw", db.langLemmas, db.langForms, db.meta, () =>
		clearLang(db, lang),
	);
}

/** Языки, у которых в базе есть словарь. */
export async function langDictionaries(db: WordsDb): Promise<LangCode[]> {
	const prefix = `${META_KEY}:`;
	return (await db.meta.where("key").startsWith(prefix).primaryKeys()).map(
		(key) => key.slice(prefix.length) as LangCode,
	);
}

/** Раскладка словаря по корзинам: пустые корзины не пишутся. */
export function bucketize(lang: LangCode, bundle: DictBundle) {
	const lemmas = new Map<number, LangLemmaRow>();
	for (const [lemma, entry] of Object.entries(bundle.lemmas)) {
		const bucket = bucketOf(lemma, LEMMA_BUCKETS);
		let row = lemmas.get(bucket);
		if (!row) {
			row = { lang, bucket, lemmas: {} };
			lemmas.set(bucket, row);
		}
		row.lemmas[lemma] = entry;
	}
	const forms = new Map<number, LangFormRow>();
	for (const [form, list] of Object.entries(bundle.forms)) {
		const bucket = bucketOf(form, FORM_BUCKETS);
		let row = forms.get(bucket);
		if (!row) {
			row = { lang, bucket, forms: {} };
			forms.set(bucket, row);
		}
		row.forms[form] = list;
	}
	return { lemmas: [...lemmas.values()], forms: [...forms.values()] };
}

/**
 * Словарь языка из файла расширения — в IndexedDB, если там другая версия или его ещё нет (Я6).
 * Одна транзакция, как у английского: фон, убитый посреди записи, не оставит половины словаря с
 * записью о версии. `onProgress` — доля записанных корзин, 0…1. Вернёт `true`, если загружал.
 */
export async function ensureLangDictionary(
	db: WordsDb,
	lang: LangCode,
	version: string,
	load: () => Promise<DictBundle>,
	onProgress: (done: number) => void = () => {},
	now = Date.now,
): Promise<boolean> {
	if ((await langDictionaryVersion(db, lang)) === version) return false;
	onProgress(0);
	const bundle = await load();
	const { lemmas, forms } = bucketize(lang, bundle);
	const total = lemmas.length + forms.length;
	let done = 0;
	await db.transaction("rw", db.langLemmas, db.langForms, db.meta, async () => {
		await clearLang(db, lang);
		for (const [table, rows] of [
			[db.langLemmas, lemmas],
			[db.langForms, forms],
		] as const)
			for (let i = 0; i < rows.length; i += BUCKET_CHUNK) {
				const chunk = rows.slice(i, i + BUCKET_CHUNK);
				// Таблицы разные, а пачка — одного вида: TS не сводит объединение сам.
				await (table as typeof db.langLemmas).bulkPut(chunk as LangLemmaRow[]);
				done += chunk.length;
				onProgress(total ? done / total : 1);
			}
		await db.meta.put({
			key: langMetaKey(lang),
			version,
			loadedAt: now(),
			rows:
				Object.keys(bundle.lemmas).length + Object.keys(bundle.forms).length,
		});
	});
	onProgress(1);
	return true;
}

/** Словарь языка в базе. Готов ли он — решает вызывающий (`langDictionaryVersion`). */
export function langDictionaryReader(db: WordsDb, lang: LangCode): DictReader {
	return {
		async entries(lemmas) {
			const buckets = [
				...new Set(lemmas.map((lemma) => bucketOf(lemma, LEMMA_BUCKETS))),
			];
			const rows = await db.langLemmas.bulkGet(
				buckets.map((bucket) => [lang, bucket]),
			);
			const byBucket = new Map(buckets.map((b, i) => [b, rows[i]]));
			return lemmas.map((lemma) => {
				const row = byBucket.get(bucketOf(lemma, LEMMA_BUCKETS));
				const entry =
					row && Object.hasOwn(row.lemmas, lemma)
						? row.lemmas[lemma]
						: undefined;
				return entry && { lemma, ...entry };
			});
		},
		async lemmasOfForm(form) {
			const row = await db.langForms.get([lang, bucketOf(form, FORM_BUCKETS)]);
			return (
				(row && Object.hasOwn(row.forms, form) ? row.forms[form] : []) ?? []
			);
		},
	};
}
