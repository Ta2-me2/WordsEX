// Офлайн-словари (SPEC §5 «Словарь», F5): статьи английского Викисловаря с русскими переводами и
// словоформы (ran → run) вместо лемматизатора. Английский — свой файл (этап 13), 27 других языков с
// пробелами (Я5) и японский, китайский, тайский (Я9b) — `dictionaries/<язык>`. Собирает
// `tools/build-dictionary`.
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
	/** Чтение (Я9b): кана у японского (`飲む` → のむ), пиньинь у китайского (`學習` → xuéxí). */
	read?: string;
	/** Китайская статья: запись упрощённым письмом, если она не равна ключу (`學習` → 学习). */
	simp?: string;
	pos: string[];
	senses: DictSense[];
}

/**
 * Языки со своим словарём: языки Words, кроме английского — у него свой файл. С пробелами — Я5,
 * японский, китайский и тайский — Я9b. Порядок — как `LANG_CODES`.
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
	"ja",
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
	"th",
	"tr",
	"uk",
	"vi",
	"zh",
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
 * частям (`didn't` → do, not). Неизвестное слово — `[]`. Не английский — `lookupLang` (Я5b).
 */
export async function lookup(
	reader: DictReader,
	token: string,
	lang: LangCode = "en",
): Promise<DictEntry[]> {
	if (lang !== "en") return lookupLang(reader, token, lang);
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

/**
 * Главная статья слова: первая с русскими словами, нет таких — первая (Я6b). У `casas` первой идёт
 * фамилия «Casas», а нужна casa. В английском словаре все статьи с русскими словами — там это первая.
 */
export const mainEntry = (
	entries: readonly DictEntry[],
): DictEntry | undefined =>
	entries.find((e) => e.senses.some((sense) => sense.ru.length)) ?? entries[0];

/**
 * Написание начальной формы: `head` статьи, нет его — ключ леммы. Немецкое существительное — всегда
 * с заглавной: у `licht` одна статья на «Licht» и «licht», и `head` у неё нет (Я6b). Китайская
 * статья — письмом слова из реплики (Я9b): ключ традиционный (`學習`), а слово `学习` — упрощённое.
 */
export function spelling(
	entry: DictEntry,
	lang: LangCode = "en",
	word?: string,
): string {
	if (entry.head) return entry.head;
	if (entry.simp && word !== undefined && langKey(lang, word) !== entry.lemma)
		return entry.simp;
	if (lang === "de" && entry.pos[0] === "noun")
		return entry.lemma.charAt(0).toUpperCase() + entry.lemma.slice(1);
	return entry.lemma;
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

// Поиск в словарях других языков (Я5b, DECISIONS п. 282). Слово ищется целиком; нет у найденного
// русских слов — пробуются разборы: элизия (`qu'on` → que, on), дефис (`est-ce` → est, ce), глагол с
// местоимением (`farlo` → fare, lo). Побеждает первый разбор с русскими словами; ни у кого их нет —
// слово целиком, иначе первый найденный разбор.

/** Артикль и местоимение сливаются со словом через апостроф: `l'homme`, `dell'anno`, `qu'on`. */
const ELISION: ReadonlySet<LangCode> = new Set(["fr", "it"]);
const ELIDED = /^(\p{L}{1,7})'(\p{L}.*)$/u;

/**
 * Местоимения на конце глагола (`farlo`, `prendermi`, `dímelo`), длинные первыми. У итальянского
 * инфинитив теряет `-e` (`far` → fare), у испанского у основы бывает ударение (`dí` → di).
 */
const ENCLITICS: Partial<Record<LangCode, readonly string[]>> = {
	it: [
		"glielo",
		"gliela",
		"glieli",
		"gliele",
		"gliene",
		"melo",
		"mela",
		"meli",
		"mele",
		"telo",
		"tela",
		"selo",
		"sela",
		"celo",
		"cela",
		"velo",
		"vela",
		"mene",
		"tene",
		"sene",
		"cene",
		"vene",
		"gli",
		"lo",
		"la",
		"li",
		"le",
		"mi",
		"ti",
		"ci",
		"vi",
		"si",
		"ne",
	],
	es: [
		"selos",
		"selas",
		"selo",
		"sela",
		"melo",
		"mela",
		"telo",
		"tela",
		"nosla",
		"noslo",
		"los",
		"las",
		"les",
		"nos",
		"lo",
		"la",
		"le",
		"me",
		"te",
		"se",
		"os",
	],
};
const ACUTE = /\u0301/g;

const hasRu = (entries: readonly DictEntry[]) =>
	entries.some((e) => e.senses.some((s) => s.ru.length > 0));

/** Статьи нескольких частей слова без повторов, по порядку частей. */
async function partsOf(
	reader: DictReader,
	parts: readonly string[],
): Promise<DictEntry[]> {
	const found = (
		await Promise.all(parts.map((part) => entriesOf(reader, part)))
	).flat();
	return found.filter(
		(entry, i) => found.findIndex((e) => e.lemma === entry.lemma) === i,
	);
}

/** Разборы слова по порядку: каждый — части, которые ищутся отдельно. */
export function splits(key: string, lang: LangCode): string[][] {
	const out: string[][] = [];
	const elided = ELISION.has(lang) ? key.match(ELIDED) : null;
	// Главное слово — первым: в попапе важнее `homme`, чем `l'`.
	if (elided?.[1] && elided[2]) out.push([elided[2], `${elided[1]}'`]);
	if (key.includes("-")) {
		// `va-t-il`: `t` — вставка для благозвучия, не слово.
		const parts = key.split("-").filter((p) => p && p !== "t");
		if (parts.length > 1) out.push(parts);
	}
	for (const end of ENCLITICS[lang] ?? []) {
		if (!key.endsWith(end) || key.length - end.length < 2) continue;
		const stem = key.slice(0, -end.length);
		const plain = stem.normalize("NFD").replace(ACUTE, "").normalize("NFC");
		const verbs =
			lang === "it" ? [`${stem}e`, stem] : [...new Set([stem, plain])];
		for (const verb of verbs) out.push([verb, end]);
	}
	return out;
}

// Корейские частицы приклеены к слову (`커피를`, `때까지`, `씨한테`), в словаре их со словом нет
// (этап 32). Частиц бывает две подряд (`집에서는`), поэтому список режется дважды; длинные — первыми.
const JOSA: readonly string[] = [
	"으로부터",
	"에게서는",
	"이라고",
	"이라는",
	"이라도",
	"에게서",
	"한테서",
	"으로서",
	"으로써",
	"이든지",
	"라고",
	"라는",
	"라도",
	"에서",
	"에게",
	"한테",
	"까지",
	"부터",
	"처럼",
	"보다",
	"마다",
	"조차",
	"마저",
	"밖에",
	"만큼",
	"대로",
	"으로",
	"로서",
	"로써",
	"께서",
	"하고",
	"이랑",
	"이나",
	"이야",
	"이에요",
	"예요",
	"입니다",
	"이면",
	"은",
	"는",
	"이",
	"가",
	"을",
	"를",
	"에",
	"의",
	"와",
	"과",
	"도",
	"만",
	"로",
	"께",
	"랑",
	"나",
	"야",
	"아",
	"요",
	"들",
].sort((a, b) => b.length - a.length);
const HANGUL = /^\p{Script=Hangul}+$/u;
/** К чему частица приклеивается: к имени, местоимению, числу, наречию — не к основе глагола. */
const JOSA_HOST = new Set([
	"noun",
	"name",
	"pron",
	"num",
	"adv",
	"counter",
	"det",
	"intj",
]);

/** Корейское слово без частиц, длинный остаток — первым: `집에서는` → 집에서, 집에, 집. */
export function withoutJosa(key: string): string[] {
	if (!HANGUL.test(key)) return [];
	const out = new Set<string>();
	const cut = (word: string, depth: number) => {
		for (const end of JOSA)
			if (word.length > end.length && word.endsWith(end)) {
				const stem = word.slice(0, -end.length);
				out.add(stem);
				if (depth > 1) cut(stem, depth - 1);
			}
	};
	cut(key, 3);
	return [...out].sort((a, b) => b.length - a.length);
}

/** Письмо без пробелов (Я9b): хань, кана, тайский — как `UNSPACED` в `cues.ts`. */
const UNSPACED_KEY =
	/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}ー々〆]/u;

/**
 * Начала слова письма без пробелов, длинные первыми (Я9b): деление на слова (Я9a) склеивает
 * японский хвост (`いいです`, `勉強して`), а в словаре — `いい`, `勉強`. Одна буква — только у
 * иероглифа: кана `し` от `します` найдёт не то.
 */
export function prefixes(key: string): string[] {
	if (!UNSPACED_KEY.test(key)) return [];
	const chars = [...key];
	const out: string[] = [];
	for (let n = chars.length - 1; n >= 1; n--) {
		const head = chars.slice(0, n).join("");
		if (n === 1 && !/\p{Script=Han}/u.test(head)) continue;
		out.push(head);
	}
	return out;
}

async function lookupLang(
	reader: DictReader,
	token: string,
	lang: LangCode,
): Promise<DictEntry[]> {
	const key = langKey(lang, token);
	if (!key) return [];
	const whole = await entriesOf(reader, key);
	if (hasRu(whole)) return whole;
	// Слово целиком есть — оно и есть (`喫茶店`, а не `喫茶`); нет — самое длинное начало.
	if (!whole.length)
		for (const head of prefixes(key)) {
			const found = await entriesOf(reader, head);
			if (found.length) return found;
		}
	if (lang === "ko")
		for (const stem of withoutJosa(key)) {
			const found = (await entriesOf(reader, stem)).filter((entry) =>
				entry.pos.some((pos) => JOSA_HOST.has(pos)),
			);
			// Слово целиком есть, но без русских слов (`아직도`) — уступает основе с русскими.
			if (whole.length ? hasRu(found) : found.length) return found;
		}
	let fallback: DictEntry[] = whole;
	for (const parts of splits(key, lang)) {
		const found = await partsOf(reader, parts);
		// Глагол с местоимением засчитан, только если глагол нашёлся: `bene` — не `ben` + `e`.
		if (!(await entriesOf(reader, parts[0] ?? "")).length) continue;
		if (hasRu(found)) return found;
		if (!fallback.length) fallback = found;
	}
	return fallback;
}
