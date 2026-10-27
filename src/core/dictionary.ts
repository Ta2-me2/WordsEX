// Офлайн-словарь EN→RU (SPEC §5 «Словарь», F5): статьи английского Викисловаря с русскими
// переводами и словоформы (ran → run) вместо лемматизатора. Собирает `tools/build-dictionary`.

/** Значение статьи: английская подпись из таблицы переводов и русские слова к ней. */
export interface DictSense {
	pos: string;
	gloss: string;
	ru: string[];
}

export interface DictEntry {
	/** В нижнем регистре: `i`, `run`, `give up`. */
	lemma: string;
	ipa?: string;
	pos: string[];
	senses: DictSense[];
}

/** Файл словаря в расширении: статьи по лемме и формы → леммы (`left → [leave]`). */
export interface DictBundle {
	lemmas: Record<string, Omit<DictEntry, "lemma">>;
	forms: Record<string, string[]>;
}

/** `dictionary.meta.json` рядом с файлом: версия — по ней фон решает, перезаливать ли IndexedDB. */
export interface DictMeta {
	version: string;
	built: string;
	lemmas: number;
	forms: number;
	bytes: number;
}

/** Доступ к словарю: в IndexedDB фона или в памяти (тесты, сборщик). */
export interface DictReader {
	entries(lemmas: string[]): Promise<(DictEntry | undefined)[]>;
	lemmasOfForm(form: string): Promise<string[]>;
}

/** Ключ словаря: нижний регистр, типографский апостроф — прямой. */
export const dictKey = (word: string) =>
	word.toLowerCase().replace(/’/g, "'").trim();

/** Варианты написания токена по порядку: сам токен, затем без `'s` и с `-ing` вместо `-in'`. */
export function candidates(token: string): string[] {
	const word = dictKey(token);
	const out = [word];
	if (word.endsWith("in'")) out.push(`${word.slice(0, -1)}g`);
	if (word.endsWith("'s")) out.push(word.slice(0, -2));
	else if (word.endsWith("s'")) out.push(word.slice(0, -1));
	return out;
}

/**
 * Статьи для токена: сначала слово как лемма, затем леммы его форм (`left` → left, leave).
 * Первый вариант написания, у которого что-то нашлось, побеждает. Неизвестное слово — `[]`.
 */
export async function lookup(
	reader: DictReader,
	token: string,
): Promise<DictEntry[]> {
	for (const word of candidates(token)) {
		if (!word) continue;
		const lemmas = [...new Set([word, ...(await reader.lemmasOfForm(word))])];
		const found = (await reader.entries(lemmas)).filter(
			(entry): entry is DictEntry => Boolean(entry),
		);
		if (found.length) return found;
	}
	return [];
}

/** Словарь из файла в памяти. `hasOwn`: слова `constructor` и `__proto__` — не поля объекта. */
export function bundleReader(bundle: DictBundle): DictReader {
	return {
		entries: async (lemmas) =>
			lemmas.map((lemma) => {
				const entry = Object.hasOwn(bundle.lemmas, lemma)
					? bundle.lemmas[lemma]
					: undefined;
				return entry && { lemma, ...entry };
			}),
		lemmasOfForm: async (form) =>
			(Object.hasOwn(bundle.forms, form) ? bundle.forms[form] : undefined) ??
			[],
	};
}
