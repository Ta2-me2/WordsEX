// Офлайн-словари (SPEC §5 «Словарь», F5): статьи английского Викисловаря с русскими переводами и
// словоформы (ran → run) вместо лемматизатора. Английский — свой файл (этап 13), 27 других языков с
// пробелами — `dictionaries/<язык>` (Я5). Собирает `tools/build-dictionary`.
import type { LangCode } from "./languages";

/** Значение статьи: английская подпись из таблицы переводов и русские слова к ней. */
export interface DictSense {
	pos: string;
	gloss: string;
	ru: string[];
}

export interface DictEntry {
	/** В нижнем регистре: `i`, `run`, `give up`. */
	lemma: string;
	/** Написание статьи, если оно не равно ключу: немецкое `Haus` при ключе `haus` (не у английского). */
	head?: string;
	/** Род существительного: `m`, `f`, `n`, `c` (общий), несколько — через `/` (`m/n`). */
	g?: string;
	ipa?: string;
	pos: string[];
	senses: DictSense[];
}

/**
 * Языки со своим словарём (Я5): языки Words с пробелами, кроме английского — у него свой файл.
 * Японский, китайский и тайский — Я9. Порядок — как `LANG_CODES`.
 */
export const DICT_LANGS: readonly LangCode[] = [
	"ar",
	"cs",
	"da",
	"de",
	"el",
	"es",
	"fi",
	"fr",
	"he",
	"hi",
	"hr",
	"hu",
	"id",
	"it",
	"ka",
	"kk",
	"ko",
	"nb",
	"nl",
	"pl",
	"pt",
	"ro",
	"ru",
	"sv",
	"tr",
	"uk",
	"vi",
];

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

// Знаки, которых в субтитрах нет, а в Викисловаре есть (Я5, DECISIONS п. 281): ударения в русском,
// украинском и казахском (`до́ма`), огласовки и татвиль в арабском, никуд в иврите, тоны и долгота в
// хорватском (`kȕća`). Буквы с ними (`ё`, `й`, `ć`, `č`) остаются.
const STRESS = /[\u0300\u0301]/g;
const HARAKAT = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;
const NIQQUD = /[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7]/g;
const TONES = /[\u0300\u0304\u030F\u0311]/g;
const TONE_ACUTE = /([aeiouAEIOUrR])\u0301/g;

const MARKS: Partial<Record<LangCode, (nfd: string) => string>> = {
	ru: (w) => w.replace(STRESS, ""),
	uk: (w) => w.replace(STRESS, ""),
	kk: (w) => w.replace(STRESS, ""),
	ar: (w) => w.replace(HARAKAT, ""),
	he: (w) => w.replace(NIQQUD, ""),
	hr: (w) => w.replace(TONES, "").replace(TONE_ACUTE, "$1"),
};

/** Ключ словаря языка: `dictKey` и без знаков, которых нет в субтитрах. У английского — ровно `dictKey`. */
export function langKey(lang: LangCode, word: string): string {
	const key = dictKey(word);
	const strip = MARKS[lang];
	return strip ? strip(key.normalize("NFD")).normalize("NFC") : key;
}

// Разговорные написания без русских переводов в Викисловаре → слово, у которого они есть
// (этап 13b: частые промахи на тестовом наборе).
const SPOKEN = new Map([
	["gonna", "going"],
	["wanna", "want"],
	["gotta", "got"],
	["outta", "out"],
	["'cause", "because"],
	["'em", "them"],
	["okay", "ok"],
	["mom", "mum"],
	["mr", "mister"],
	["im", "i'm"],
]);

/** Варианты написания токена по порядку: сам токен, словарное вместо разговорного, без `'s`, `-ing` вместо `-in'`. */
export function candidates(token: string): string[] {
	const word = dictKey(token);
	const out = [word];
	const spoken = SPOKEN.get(word);
	if (spoken) out.push(spoken);
	if (word.endsWith("in'")) out.push(`${word.slice(0, -1)}g`);
	if (word.endsWith("'s")) out.push(word.slice(0, -2));
	else if (word.endsWith("s'")) out.push(word.slice(0, -1));
	return out;
}

const NOT_HEAD = new Map([
	["can't", "can"],
	["won't", "will"],
	["ain't", "be"],
	["shan't", "shall"],
]);
const CLITICS = [
	["n't", "not"],
	["'re", "be"],
	["'m", "be"],
	["'ve", "have"],
	["'ll", "will"],
	["'d", "would"],
] as const;

/** Стяжение по частям: `you're` → you, be; `can't` → can, not. Не стяжение — `null`. */
export function contraction(word: string): [string, string] | null {
	const head = NOT_HEAD.get(word);
	if (head) return [head, "not"];
	for (const [end, aux] of CLITICS)
		if (word.endsWith(end) && word.length > end.length)
			return [word.slice(0, -end.length), aux];
	return null;
}

async function entriesOf(
	reader: DictReader,
	word: string,
): Promise<DictEntry[]> {
	const lemmas = [...new Set([word, ...(await reader.lemmasOfForm(word))])];
	return (await reader.entries(lemmas)).filter((entry): entry is DictEntry =>
		Boolean(entry),
	);
}

// Дополнение внутри фразового глагола: «pull it off» → pull off (F5, этап 16).
const OBJECTS = new Set([
	"it",
	"him",
	"her",
	"them",
	"me",
	"you",
	"us",
	"this",
	"that",
	"something",
	"someone",
	"somebody",
]);

/**
 * Варианты словосочетания для словаря по порядку: как есть, потом без дополнений внутри
 * («pull it off» → pull off). Одно слово — `[]`: его ищет обычный путь.
 */
export function phraseVariants(phrase: string): string[] {
	const words = dictKey(phrase).split(/\s+/).filter(Boolean);
	if (words.length < 2) return [];
	const inner = words.filter(
		(w, i) => i === 0 || i === words.length - 1 || !OBJECTS.has(w),
	);
	return [...new Set([words.join(" "), inner.join(" ")])].filter((v) =>
		v.includes(" "),
	);
}

async function lookupPhrase(
	reader: DictReader,
	variants: string[],
): Promise<DictEntry[]> {
	for (const variant of variants) {
		const found = await entriesOf(reader, variant);
		if (found.length) return found;
	}
	// Формы фразы в таблице нет — форма первого слова: «pulled it off» → pull off.
	for (const variant of variants) {
		const [head = "", ...rest] = variant.split(" ");
		for (const lemma of await reader.lemmasOfForm(head)) {
			const found = await entriesOf(reader, [lemma, ...rest].join(" "));
			if (found.length) return found;
		}
	}
	return [];
}

/**
 * Статьи для токена: сначала слово как лемма, затем леммы его форм (`left` → left, leave).
 * Первый вариант написания, у которого что-то нашлось, побеждает. Не нашлось — стяжение по
 * частям (`didn't` → do, not). Неизвестное слово — `[]`.
 */
export async function lookup(
	reader: DictReader,
	token: string,
): Promise<DictEntry[]> {
	const variants = phraseVariants(token);
	if (variants.length) return lookupPhrase(reader, variants);
	const words = candidates(token).filter(Boolean);
	for (const word of words) {
		const found = await entriesOf(reader, word);
		if (found.length) return found;
	}
	for (const word of words) {
		const parts = contraction(word);
		if (!parts) continue;
		const found = (
			await Promise.all(parts.map((part) => entriesOf(reader, part)))
		).flat();
		if (found.length)
			return found.filter(
				(entry, i) => found.findIndex((e) => e.lemma === entry.lemma) === i,
			);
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
