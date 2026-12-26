// Словари 30 языков (Я5, DECISIONS п. 268–272, 281; японский, китайский, тайский — Я9b, п. 290) из
// того же дампа английского Викисловаря: чистая логика без файлов. Статьи языка дают леммы (значения — по-английски), IPA, род и формы
// («form of» и таблица `forms`); русские слова — через таблицы переводов английских статей (`house`:
// Haus и «дом» в одном значении). Вид файла — как у английского, `DictBundle`.
import {
	type DictBundle,
	type DictEntry,
	type DictSense,
	langKey,
} from "../../src/core/dictionary.ts";
import type { LangCode } from "../../src/core/languages.ts";
import { firstSenses, NOT_FORM, plainRu, russianWord } from "./build.ts";

/** Поля статьи wiktextract, которые нужны словарям языков. */
export interface LangWiktEntry {
	word?: string;
	lang_code?: string;
	pos?: string;
	tags?: string[];
	sounds?: { ipa?: string; zh_pron?: string; tags?: string[] }[];
	forms?: {
		form?: string;
		tags?: string[];
		ruby?: [string, string][];
		source?: string;
	}[];
	/** Куда ведёт «мягкая ссылка» (`soft-redirect`): `学习` → 學習, `たべる` → 食べる. */
	redirects?: string[];
	head_templates?: { name?: string; args?: Record<string, string> }[];
	translations?: PivotTranslation[];
	senses?: {
		glosses?: string[];
		tags?: string[];
		form_of?: { word?: string }[];
		alt_of?: { word?: string }[];
		translations?: PivotTranslation[];
	}[];
}

interface PivotTranslation {
	lang_code?: string;
	code?: string;
	lang?: string;
	sense?: string;
	word?: string;
	tags?: string[];
}

/** Пределы размера (бюджет — ≤ 8 МБ gzip на язык, ≤ 85 МБ всё вместе с английским, п. 290). */
export const LIMITS = {
	/** Значений на лемму с русскими словами, части речи по очереди. */
	senses: 4,
	/**
	 * Значений у леммы без русских слов. Русские слова через английский есть у частых слов (таблицы
	 * переводов пишут для них), поэтому лемма без них — почти всегда редкая: одно значение, без форм и IPA.
	 */
	bareSenses: 1,
	/** Значений у имени собственного (`Berlin`): в субтитрах нужно одно. */
	nameSenses: 1,
	/** Длина значения в знаках. */
	gloss: 60,
	/** Русских слов на лемму. */
	ru: 4,
	/** Связей с английскими статьями на слово языка: у частых слов их десятки. */
	links: 40,
	/** Значений статьи на часть речи, среди которых ищем место русским словам (этап 32). */
	matchSenses: 30,
};
const MAX_WORDS = 4;
const SHARDS = 16;

/** Откуда язык в дампе: хорватского нет, он — сербохорватский `sh` латиницей (п. 270). */
const SOURCE: Partial<Record<LangCode, string>> = { hr: "sh" };
/** Коды языка в таблицах переводов английских статей. */
const PIVOT_CODES: Partial<Record<LangCode, string[]>> = {
	hr: ["sh", "hr"],
	nb: ["nb", "no"],
	// Китайский в таблицах переводов — `cmn` («Chinese Mandarin»), реже `zh` (Я9b).
	zh: ["cmn", "zh"],
};
const CYRILLIC = /\p{Script=Cyrillic}/u;
/** Языки, где слово на кириллице — не слово языка (хорватский — латиницей). */
const LATIN_ONLY: ReadonlySet<LangCode> = new Set(["hr"]);

/**
 * Не формы для попапа: производные слова (уменьшительное `Häuschen` — своя статья), притяжательные
 * (`taloni` — «мой дом» у fi, tr, hu, he: миллионы строк, п. 272), запись другим письмом и ошибки разбора.
 */
const LANG_NOT_FORM = new Set([
	...NOT_FORM,
	"diminutive",
	"augmentative",
	"pejorative",
	"endearing",
	"adjective",
	"relational",
	"possessive",
	"singular-possessive",
	"plural-possessive",
	"possessed-single",
	"possessed-many",
	"possessed-form",
	"Cyrillic",
	"error-unrecognized-form",
	// Вспомогательный глагол в таблице спряжения (`haben` у 4 465 немецких глаголов, `sein` — у 662).
	"auxiliary",
	"abbreviation",
]);
/**
 * Редкие падежи и наклонение финского (инструктив, абессив, комитатив, потенциал) — 14 % его форм,
 * в разговоре почти не встречаются; без них финский влезает в 8 МБ.
 */
const RARE_FORM: Partial<Record<LangCode, ReadonlySet<string>>> = {
	fi: new Set(["instructive", "abessive", "comitative", "potential", "rare"]),
};
/** Языки без русских слов через английский: формы и значения — у всех лемм. */
const NO_PIVOT: ReadonlySet<LangCode> = new Set(["ru"]);

/** Пометки значения, из-за которых `alt_of` — не вариант написания для поиска. */
const NOT_ALT = new Set([...NOT_FORM].filter((tag) => tag !== "alternative"));
/** Устаревшие значения уступают место живым, если живые у статьи есть. */
const OLD_SENSE = new Set(["obsolete", "archaic", "dated", "historical"]);
const GENDER: Record<string, string> = {
	masculine: "m",
	feminine: "f",
	neuter: "n",
	"common-gender": "c",
	common: "c",
};
const GENDER_ORDER = ["m", "f", "n", "c"];

const usable = (key: string) =>
	key.length > 0 &&
	key.length <= 40 &&
	!key.startsWith("-") &&
	!key.endsWith("-") &&
	key.split(" ").length <= MAX_WORDS;

type Sense = NonNullable<LangWiktEntry["senses"]>[number];
const isFormOf = (s: Sense) =>
	!!s.form_of?.length || !!s.tags?.includes("form-of");
/**
 * Вариант написания (`daß` → dass, `schonmal` → schon mal). Слитная форма (`della` — «di la», `al`,
 * `geht's`) Викисловарём тоже помечена `alt-of`, но цель у неё — два слова: это статья со своим
 * значением, а не вариант.
 */
const isAltOf = (s: Sense) =>
	(!!s.alt_of?.length || !!s.tags?.includes("alt-of")) &&
	!s.tags?.includes("contraction");
const hasTag = (tags: string[] | undefined, set: ReadonlySet<string>) =>
	!!tags?.some((tag) => set.has(tag));

/** Цель «form of» без хвоста разбора: у `ho` — «avere and» («… of avere and (obsolete) havere»). */
export const formTarget = (word: string) =>
	word.replace(/\s+(?:and|or)$/u, "").trim();

/** Значение одной строкой: последнее (самое точное у подзначения), заголовок `book:` — впереди. */
export function glossOf(glosses: string[] | undefined): string {
	const list = (glosses ?? []).map((g) => g.trim()).filter(Boolean);
	const last = list.at(-1) ?? "";
	const parent = list.length > 1 ? list[0] : undefined;
	const text = parent?.endsWith(":") ? `${parent} ${last}` : last;
	return cut(text, LIMITS.gloss);
}

/** Обрезка по слову с многоточием. */
function cut(text: string, max: number): string {
	if (text.length <= max) return text;
	const head = text.slice(0, max - 1);
	const space = head.lastIndexOf(" ");
	return `${(space > max / 2 ? head.slice(0, space) : head).replace(/[\s,;:(]+$/u, "")}…`;
}

interface LemmaState {
	ipa?: string;
	read?: string;
	simp?: string;
	pos: Set<string>;
	/** Значения по части речи: все (`matchSenses`) — в словарь попадут первые `senses`. */
	senses: Map<string, FullSense[]>;
	/** Написания статей с этим ключом: `Haus`; разные (`essen` и `Essen`) — написания нет. */
	heads: Set<string>;
	genders: Set<string>;
}

interface LangState {
	lemmas: Map<string, LemmaState>;
	/** Формы по частям: у финского форм больше, чем держит одна `Map` (2^24). */
	forms: Map<string, string | string[]>[];
	/** Слово языка → группы переводов английских статей, где оно стоит рядом с русским. */
	ru: Map<string, PivotLink[]>;
}

interface FullSense {
	pos: string;
	gloss: string;
	/** Полный текст, если `gloss` обрезан или стоит под общим («line, row» → «in a text»): сверяем по нему. */
	text?: string;
}

/** Одно значение английской статьи: `cock` «penis» → русские слова. Общая на все слова группы. */
export interface PivotLink {
	en: string;
	sense: string;
	ru: string[];
}

export interface LangStats {
	lemmas: number;
	forms: number;
	/** Доли лемм с IPA, с русскими словами, с родом (у существительных). */
	ipa: number;
	ru: number;
	gender: number;
}

const shardOf = (key: string) => (key.charCodeAt(0) + key.length) % SHARDS;

// Японский и китайский (Я9b, DECISIONS п. 290). Статьи японского глагола часто лежат под каной
// (`のむ`, значения «飲む, 呑む: to drink»), а иероглифами — только «мягкая ссылка»; китайские — под
// традиционным письмом (`學習`), упрощённое `学习` — ссылка и форма. Предобработка превращает такие
// статьи в обычные: лемма — запись иероглифами, чтение — поле статьи, кана и упрощённое письмо — формы.

const HAN = /\p{Script=Han}/u;
const KANA = /^[\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u;
/** Запись CJK: иероглифы, кана, знак повтора. Латиница (`nomu`) — ромадзи, не форма. */
const CJK = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々〆]+$/u;
/** Значение канной статьи с иероглифической записью впереди: «飲む, 呑む: to drink». */
const KANJI_GLOSS =
	/^((?:[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々]+, )*[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々]+): (.+)$/u;
/** Части речи без слов для попапа: отдельный иероглиф у японского, слог, ромадзи. */
const SKIP_POS: Partial<Record<LangCode, ReadonlySet<string>>> = {
	ja: new Set(["character", "syllable", "romanization", "affix"]),
	zh: new Set(["romanization", "syllable"]),
};
/** Значения диалектов, а не путунхуа: у `嗎` их пять, а нужно одно. */
const ZH_DIALECT = new Set([
	"Cantonese",
	"Hokkien",
	"Min",
	"Min-Nan",
	"Min-Dong",
	"Min-Bei",
	"Southern-Min",
	"Xiamen",
	"Quanzhou",
	"Zhangzhou",
	"Zhangzhou-Hokkien",
	"Taiwanese-Hokkien",
	"Philippine",
	"Hakka",
	"Wu",
	"Shanghainese",
	"Teochew",
	"Xiang",
	"Gan",
	"Jin",
	"Puxian-Min",
	"Hainanese",
	"Leizhou-Min",
	"Sichuanese",
	"Dungan",
	"Classical",
]);
const CLASSIFIER = /\s*\(Classifier:[^)]*\)/gu;
const isZhDialect = (tags: string[] | undefined) =>
	!tags?.includes("Mandarin") && hasTag(tags, ZH_DIALECT);

/** Чтение японской записи по `ruby` (`勉強` + [勉,べん][強,きょう] → べんきょう). Не вышло — нет. */
export function rubyReading(
	word: string,
	ruby: readonly [string, string][] | undefined,
): string | undefined {
	if (!ruby?.length) return undefined;
	let out = "";
	let rest = word;
	for (const [base, rt] of ruby) {
		const i = rest.indexOf(base);
		if (i < 0) return undefined;
		out += rest.slice(0, i) + rt;
		rest = rest.slice(i + base.length);
	}
	out += rest;
	return KANA.test(out) ? out : undefined;
}

/** Чтение японской статьи: `ruby` канонической записи, нет его — кана из шаблона заголовка. */
function jaReading(entry: LangWiktEntry, word: string): string | undefined {
	if (KANA.test(word)) return undefined;
	for (const f of entry.forms ?? [])
		if (f.tags?.includes("canonical")) {
			const read = rubyReading(word, f.ruby);
			if (read) return read;
		}
	const arg = entry.head_templates?.[0]?.args?.["1"];
	return arg && KANA.test(arg) ? arg : undefined;
}

/** Пиньинь: первое чтение путунхуа (`ma (ma⁵／ma⁰)` → ma). */
function pinyinOf(entry: LangWiktEntry): string | undefined {
	const sound = entry.sounds?.find(
		(s) =>
			s.zh_pron && s.tags?.includes("Mandarin") && s.tags.includes("Pinyin"),
	);
	return sound?.zh_pron?.replace(/\s*\(.*$/u, "").trim() || undefined;
}

/** Формы японской статьи: только записи CJK, без классической таблицы (`ja-conj-bungo`). */
function jaForms(entry: LangWiktEntry): NonNullable<LangWiktEntry["forms"]> {
	const out: NonNullable<LangWiktEntry["forms"]> = [];
	let table = "";
	for (const f of entry.forms ?? []) {
		if (f.tags?.includes("inflection-template")) {
			table = f.form ?? "";
			continue;
		}
		if (table === "ja-conj-bungo" || !f.form || !CJK.test(f.form)) continue;
		if (hasTag(f.tags, new Set(["canonical", "romanization", "historical"])))
			continue;
		out.push(f);
	}
	return out;
}

/** Статья, готовая к общему пути, и что знает о ней только японский или китайский. */
interface Prepared {
	entry: LangWiktEntry;
	read?: string;
	simp?: string;
}

/**
 * Японская статья → статьи общего пути и формы. Канная статья со значениями «飲む, 呑む: …» делится
 * по первой записи значения: у `飲む` — значения без приставки, чтение のむ; другие записи (`呑む`),
 * кана и её формы ведут к ней, формы иероглифами (`飲みました`) — к записи с тем же первым знаком.
 */
function prepareJa(
	entry: LangWiktEntry,
	addForm: (form: string, lemma: string) => void,
): Prepared[] {
	const word = entry.word ?? "";
	const forms = jaForms(entry);
	if (!KANA.test(word))
		return [{ entry: { ...entry, forms }, read: jaReading(entry, word) }];
	const byKanji = new Map<string, Sense[]>();
	const rest: Sense[] = [];
	for (const sense of entry.senses ?? []) {
		const m = sense.glosses?.at(-1)?.match(KANJI_GLOSS);
		const spellings = m?.[1]?.split(", ") ?? [];
		const kanji = spellings.find((w) => HAN.test(w));
		if (!m || !kanji || isFormOf(sense)) {
			rest.push(sense);
			continue;
		}
		// Другие записи значения (`呑む`) — формы первой: в субтитрах они редки.
		for (const other of spellings)
			if (other !== kanji && HAN.test(other)) addForm(other, kanji);
		const glosses = [...(sense.glosses ?? [])];
		glosses[glosses.length - 1] = m[2] ?? "";
		const list = byKanji.get(kanji) ?? [];
		list.push({ ...sense, glosses });
		byKanji.set(kanji, list);
	}
	const kanjis = [...byKanji.keys()];
	for (const kanji of kanjis) addForm(word, kanji);
	for (const f of forms) {
		const form = f.form ?? "";
		const target = HAN.test(form)
			? kanjis.find((k) => k.charAt(0) === form.charAt(0))
			: word;
		if (target) addForm(form, target);
	}
	const out: Prepared[] = kanjis.map((kanji) => ({
		entry: { ...entry, word: kanji, senses: byKanji.get(kanji), forms: [] },
		read: word,
	}));
	if (rest.length) out.push({ entry: { ...entry, senses: rest, forms: [] } });
	return out;
}

/** Китайская статья: значения путунхуа, упрощённое письмо — форма и поле `simp`, пиньинь. */
function prepareZh(
	entry: LangWiktEntry,
	addForm: (form: string, lemma: string) => void,
): Prepared[] {
	const word = entry.word ?? "";
	const senses = (entry.senses ?? [])
		.filter((s) => !isZhDialect(s.tags))
		.map((s) => ({
			...s,
			// «school (Classifier: 所 m; 家 m)» — счётные слова попапу не нужны.
			glosses: s.glosses?.map((g) => g.replace(CLASSIFIER, "")),
		}));
	if (!senses.length) return [];
	const simp = entry.forms?.find(
		(f) =>
			f.tags?.includes("Simplified-Chinese") &&
			// `么` у `嗎` — упрощённая запись варианта 麼, а не самого слова.
			!f.tags.includes("alternative") &&
			f.form &&
			CJK.test(f.form),
	)?.form;
	if (simp && simp !== word) addForm(simp, word);
	return [
		{
			entry: { ...entry, senses, forms: [] },
			read: pinyinOf(entry),
			...(simp && simp !== word ? { simp } : {}),
		},
	];
}

// Русские слова — к своему значению (этап 32, DECISIONS п. 305). Связь даёт английская статья: у
// `cock` «penis» рядом стоят чешское `pták` и русское слово. Его место — значение `pták`, где названо
// `cock`, а не первое («bird»). Раньше всё доставалось первому: «птица» переводилась грубым словом.

const plainEn = (text: string) =>
	text
		.toLowerCase()
		.replace(/’/g, "'")
		.replace(/[^\p{L}\p{N}' -]+/gu, " ")
		.replace(/\s+/g, " ")
		.trim();
const ARTICLE_EN = /^(?:to|a|an|the|be) (?=.)/;
const headEn = (text: string) => plainEn(text).replace(ARTICLE_EN, "");
/** Слова, которые есть почти в любом определении: совпадение по ним ничего не значит. */
const STOP_EN = new Set(
	"a an the to of or and in on at by for with from as is be it that which who one someone something somebody not used especially etc person thing".split(
		" ",
	),
);

/** Насколько значение подходит английской статье: 5 — первым стоит она сама, 0 — ничего общего. */
export function senseScore(
	sense: Pick<FullSense, "gloss" | "text">,
	link: Pick<PivotLink, "en" | "sense">,
): number {
	const en = headEn(link.en);
	if (!en) return 0;
	const text = sense.text ?? sense.gloss;
	// Пояснение в скобках — не само значение: «cock (penis)».
	const parts = text
		.replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
		.split(/[,;:]/)
		.map(headEn)
		.filter(Boolean);
	const at = parts.indexOf(en);
	if (at >= 0) return at === 0 ? 5 : 4;
	const words = plainEn(text);
	if (` ${words} `.includes(` ${en} `)) return STOP_EN.has(en) ? 1 : 3;
	const list = words.split(" ");
	// Другая форма того же слова: `nail` и «nails», `exist` и «existing».
	if (
		en.length > 3 &&
		list.some((w) => w.startsWith(en) && w.length - en.length <= 3)
	)
		return 2;
	const mine = new Set(list.filter((w) => w.length > 2 && !STOP_EN.has(w)));
	const common = new Set(
		plainEn(link.sense)
			.split(" ")
			.filter((w) => mine.has(w)),
	);
	return common.size >= 2 ? 1 : 0;
}

/**
 * Грубые русские слова. Берём их, только если грубо само первое значение слова (`joder`): у
 * «птицы», «хвоста» и «вынуть меч» есть и такое жаргонное значение, но в попапе ему не место.
 */
const RUDE_RU =
	/^(?:ху[йеёия]|хер|хрен$|елда|[её]б|за[её]б|вы[её]б|трах(?!е)|пизд|бля[дт]?$|бля[дт]ь|дроч|онанир|мастурб|сс?ать$|сра[тл]|говн|жоп|сись|титьк|шлюх|минет|кончать$|кончить$)/iu;
const isRude = (link: PivotLink) => link.ru.some((w) => RUDE_RU.test(w));

/**
 * Значения для словаря: первые `max` с русскими словами каждое. Связь идёт к самому подходящему
 * значению. Ни одна не подошла — слова первому, как раньше, но без грубых, если значений несколько.
 * Главное значение за пределом `max` поднимается, чтобы не потеряться.
 */
export function sensesWithRu(
	all: readonly FullSense[],
	links: readonly PivotLink[],
	max: number,
): DictSense[] {
	const found = new Map<FullSense, Map<string, number>>();
	const give = (sense: FullSense, link: PivotLink, weight: number) => {
		const counts = found.get(sense) ?? new Map<string, number>();
		for (const w of link.ru) counts.set(w, (counts.get(w) ?? 0) + weight);
		found.set(sense, counts);
	};
	const left: PivotLink[] = [];
	for (const link of links) {
		let best: FullSense | undefined;
		let score = 0;
		for (const sense of all) {
			const n = senseScore(sense, link);
			if (n > score) {
				best = sense;
				score = n;
			}
		}
		if (best) {
			if (best === all[0] || !isRude(link)) give(best, link, score);
		} else left.push(link);
	}
	const first = all[0];
	if (first && !found.size)
		for (const link of left)
			if (all.length === 1 || !isRude(link)) give(first, link, 1);
	// Главное слово, чьей английской статьи в значениях нет: `dia` — «period of 24 hours», а не «day».
	// Его дают несколько связей сразу, случайное — одна.
	if (first && left.length) {
		const placed = new Set(
			[...found.values()].flatMap((counts) => [...counts.keys()]),
		);
		const times = new Map<string, number>();
		for (const link of left)
			if (!isRude(link))
				for (const w of link.ru) times.set(w, (times.get(w) ?? 0) + 1);
		const counts = found.get(first) ?? new Map<string, number>();
		for (const [w, n] of times)
			if (n >= 2 && !placed.has(w)) counts.set(w, n * 2);
		if (counts.size) found.set(first, counts);
	}
	const kept = firstSenses([...all], max);
	// Главное значение — с самым весомым русским словом. За пределом `max` оно не теряется: встаёт
	// вторым, а если первое втрое слабее — первым (`dia`: «day» у статьи — пятое).
	const weight = (sense: FullSense | undefined) =>
		sense ? Math.max(0, ...(found.get(sense)?.values() ?? [])) : 0;
	const main = all.reduce<FullSense | undefined>(
		(best, sense) => (weight(sense) > weight(best) ? sense : best),
		undefined,
	);
	if (main && !kept.includes(main)) {
		const at = weight(main) >= weight(kept[0]) * 3 ? 0 : 1;
		// Уступает последнее значение без русских слов, нет такого — просто последнее.
		const bare = kept.findLastIndex((sense, i) => i > 0 && !found.has(sense));
		if (kept.length >= max) kept.splice(bare > 0 ? bare : kept.length - 1, 1);
		kept.splice(at, 0, main);
	}
	return kept.map((sense) => ({
		pos: sense.pos,
		gloss: sense.gloss,
		ru: [...(found.get(sense) ?? [])]
			.sort((a, b) => b[1] - a[1])
			.slice(0, LIMITS.ru)
			.map(([w]) => w),
	}));
}

/**
 * Леммы формы: порядок дампа, но намного более частая встаёт первой (`fúndela` — `fundir`).
 * Близкие не трогаем: `casas` — «дом», а не `casar`, у глагола просто больше значений.
 * Частота — сколько английских значений переводит слово. Редкую рядом с намного более частой
 * убираем: грузинское `იყო` — «был», а не форма слова «водка».
 */
export function byFrequency(
	lemmas: readonly string[],
	count: (lemma: string) => number,
): string[] {
	const [first = ""] = lemmas;
	const best = lemmas.reduce((a, b) => (count(b) > count(a) ? b : a), first);
	const top = count(best);
	const moved =
		best !== first &&
		(count(first) === 0 || (top >= 4 && top >= count(first) * 2))
			? [best, ...lemmas.filter((l) => l !== best)]
			: [...lemmas];
	return moved.filter((l) => top < 4 || count(l) > 2 || count(l) * 4 > top);
}

/** Один проход по дампу — словари языков `langs`. Английские статьи нужны ради русских слов. */
export function createLangCollector(langs: readonly LangCode[]) {
	const states = new Map<LangCode, LangState>(
		langs.map((lang) => [
			lang,
			{
				lemmas: new Map(),
				forms: Array.from({ length: SHARDS }, () => new Map()),
				ru: new Map(),
			},
		]),
	);
	// Код статьи в дампе → язык словаря; код в таблице переводов → язык словаря.
	const bySource = new Map<string, LangCode>(
		langs.map((lang) => [SOURCE[lang] ?? lang, lang]),
	);
	const byPivot = new Map<string, LangCode>(
		langs.flatMap((lang) =>
			(PIVOT_CODES[lang] ?? [lang]).map((code) => [code, lang] as const),
		),
	);
	const wordOf = (lang: LangCode, word: string) =>
		LATIN_ONLY.has(lang) && CYRILLIC.test(word) ? "" : langKey(lang, word);

	const addForm = (s: LangState, form: string, lemma: string) => {
		if (!form || !lemma || form === lemma || !usable(form)) return;
		if (form.includes(" ") && !lemma.includes(" ")) return;
		const shard = s.forms[shardOf(form)];
		const old = shard?.get(form);
		if (old === undefined) shard?.set(form, lemma);
		else if (typeof old === "string") {
			if (old !== lemma) shard?.set(form, [old, lemma]);
		} else if (!old.includes(lemma)) old.push(lemma);
	};

	const addPivot = (entry: LangWiktEntry) => {
		const all = [
			...(entry.translations ?? []),
			...(entry.senses ?? []).flatMap((sense) => sense.translations ?? []),
		];
		for (const group of Map.groupBy(
			all,
			(t) => t.sense?.trim() ?? "",
		).values()) {
			const ru = [
				...new Set(
					group
						.filter((t) => (t.lang_code ?? t.code) === "ru" && t.word)
						.map((t) => plainRu(t.word ?? ""))
						.filter((w) => w && russianWord(w)),
				),
			];
			if (!ru.length) continue;
			const link: PivotLink = {
				en: entry.word ?? "",
				sense: group[0]?.sense?.trim() ?? "",
				ru,
			};
			const seen = new Set<string>();
			for (const t of group) {
				const lang = byPivot.get(t.lang_code ?? t.code ?? "");
				// Русский словарь русских слов через английский не получает: это то же слово.
				if (!lang || lang === "ru" || !t.word) continue;
				// Китайский: только путунхуа; запись «飲 /饮» — традиционным и упрощённым письмом.
				if (
					lang === "zh" &&
					(/Cantonese/.test(t.lang ?? "") || hasTag(t.tags, ZH_DIALECT))
				)
					continue;
				const spellings =
					lang === "zh" ? t.word.split(/\s*[/／]\s*/u) : [t.word];
				for (const spelling of spellings) {
					const key = wordOf(lang, spelling);
					if (!key || seen.has(`${lang}:${key}`)) continue;
					seen.add(`${lang}:${key}`);
					const words = states.get(lang)?.ru;
					const links = words?.get(key);
					if (!links) words?.set(key, [link]);
					else if (links.length < LIMITS.links) links.push(link);
				}
			}
		}
	};

	const addEntry = (
		lang: LangCode,
		s: LangState,
		{ entry, read, simp }: Prepared,
	) => {
		if (!entry.word) return;
		const lemma = wordOf(lang, entry.word);
		if (!lemma) return;
		const senses = entry.senses ?? [];
		for (const sense of senses) {
			if (isFormOf(sense))
				for (const target of sense.form_of ?? [])
					if (target.word)
						addForm(s, lemma, wordOf(lang, formTarget(target.word)));
			if (isAltOf(sense) && !hasTag(sense.tags, NOT_ALT))
				for (const target of sense.alt_of ?? [])
					if (target.word) addForm(s, lemma, wordOf(lang, target.word));
		}
		const meanings = senses.filter(
			(sense) => !isFormOf(sense) && !isAltOf(sense) && glossOf(sense.glosses),
		);
		if (!meanings.length || !usable(lemma)) return;
		const live = meanings.filter((sense) => !hasTag(sense.tags, OLD_SENSE));
		const pos = entry.pos ?? "";
		const max = pos === "name" ? LIMITS.nameSenses : LIMITS.matchSenses;
		const state: LemmaState = s.lemmas.get(lemma) ?? {
			pos: new Set(),
			senses: new Map(),
			heads: new Set(),
			genders: new Set(),
		};
		// У японского и китайского вместо IPA — чтение (кана, пиньинь).
		if (lang !== "ja" && lang !== "zh")
			state.ipa ??= entry.sounds?.find((sound) => sound.ipa)?.ipa;
		state.read ??= read;
		state.simp ??= simp;
		state.pos.add(pos);
		const list = state.senses.get(pos) ?? [];
		for (const sense of live.length ? live : meanings) {
			const gloss = glossOf(sense.glosses);
			if (list.length < max && !list.some((x) => x.gloss === gloss)) {
				const text = sense.glosses?.join("; ");
				list.push({ pos, gloss, ...(text !== gloss && { text }) });
			}
		}
		state.senses.set(pos, list);
		state.heads.add(entry.word.normalize("NFC").replace(/’/g, "'").trim());
		if (pos === "noun") {
			const tags = [
				...(entry.tags ?? []),
				...meanings.flatMap((sense) => sense.tags ?? []),
				...(entry.forms ?? [])
					.filter((f) => f.tags?.includes("canonical"))
					.flatMap((f) => f.tags ?? []),
			];
			for (const tag of tags) {
				const g = GENDER[tag];
				if (g) state.genders.add(g);
			}
		}
		s.lemmas.set(lemma, state);
		const rare = RARE_FORM[lang];
		for (const f of entry.forms ?? [])
			if (
				f.form &&
				!hasTag(f.tags, LANG_NOT_FORM) &&
				!(rare && hasTag(f.tags, rare))
			)
				addForm(s, wordOf(lang, f.form), lemma);
	};

	return {
		add(entry: LangWiktEntry) {
			if (entry.lang_code === "en") {
				addPivot(entry);
				return;
			}
			const lang = bySource.get(entry.lang_code ?? "");
			const s = lang && states.get(lang);
			if (!lang || !s || !entry.word) return;
			const form = (from: string, to: string) =>
				addForm(s, wordOf(lang, from), wordOf(lang, to));
			// Ссылка — «мягкая» (`soft-redirect`) или упрощённый иероглиф без значений (`说` → 說).
			if (
				entry.pos === "soft-redirect" ||
				(entry.redirects?.length &&
					(entry.senses ?? []).every((sense) => !sense.glosses?.length))
			) {
				// Ссылка ведёт к статье: упрощённое → традиционное, кана → иероглифы. Иероглифы → кана
				// (`飲む` → のむ) — нет: эту запись даёт значение канной статьи.
				const target = entry.redirects?.[0];
				if (
					target &&
					(lang === "zh" || (lang === "ja" && KANA.test(entry.word)))
				)
					form(entry.word, target);
				return;
			}
			if (SKIP_POS[lang]?.has(entry.pos ?? "")) return;
			const prepared =
				lang === "ja"
					? prepareJa(entry, form)
					: lang === "zh"
						? prepareZh(entry, form)
						: [{ entry }];
			for (const one of prepared) addEntry(lang, s, one);
		},

		finish(): Map<LangCode, { bundle: DictBundle; stats: LangStats }> {
			const out = new Map<LangCode, { bundle: DictBundle; stats: LangStats }>();
			for (const [lang, s] of states) {
				// Лемма «с русским» — та, у которой есть русские слова (у русского словаря — любая).
				const rich = (lemma: string) =>
					s.lemmas.has(lemma) && (NO_PIVOT.has(lang) || s.ru.has(lemma));
				const targets = (form: string) => {
					const value = s.forms[shardOf(form)]?.get(form);
					return value === undefined
						? []
						: typeof value === "string"
							? [value]
							: value;
				};
				// Цель формы, которая сама не лемма, а форма, — на шаг дальше: `tus` → tu → tuyo.
				const resolve = (form: string) => [
					...new Set(
						targets(form).flatMap((t) =>
							s.lemmas.has(t) ? [t] : targets(t).filter((x) => x !== form),
						),
					),
				];
				const forms: [string, string[]][] = [];
				for (const shard of s.forms)
					for (const form of shard.keys()) {
						// Китайская упрощённая запись — то же слово, а не форма: ведёт к любой статье (`个` → 個).
						const list = resolve(form).filter(
							lang === "zh" ? (l) => s.lemmas.has(l) : rich,
						);
						if (list.length)
							forms.push([
								form,
								byFrequency(list, (l) => s.ru.get(l)?.length ?? 0),
							]);
					}
				s.forms = [];
				forms.sort(([a], [b]) => (a < b ? -1 : 1));
				let withIpa = 0;
				let withRu = 0;
				let nouns = 0;
				let withGender = 0;
				const lemmas: DictBundle["lemmas"] = {};
				for (const [key, e] of [...s.lemmas].sort(([a], [b]) =>
					a < b ? -1 : 1,
				)) {
					const senses = sensesWithRu(
						[...e.senses.values()].flat(),
						s.ru.get(key) ?? [],
						rich(key) ? LIMITS.senses : LIMITS.bareSenses,
					);
					const [head] = e.heads.size === 1 ? e.heads : [];
					const g = GENDER_ORDER.filter((x) => e.genders.has(x)).join("/");
					const entry: Omit<DictEntry, "lemma"> = {
						...(head && head !== key && head.toLowerCase() === key
							? { head }
							: {}),
						...(g ? { g } : {}),
						// У редкой леммы IPA нет: бюджет (у fi, pl, cs IPA почти у всех лемм).
						...(e.ipa && rich(key) ? { ipa: e.ipa } : {}),
						...(e.read ? { read: e.read } : {}),
						...(e.simp ? { simp: e.simp } : {}),
						pos: [...e.pos],
						senses,
					};
					lemmas[key] = entry;
					if (entry.ipa) withIpa++;
					if (senses.some((sense) => sense.ru.length)) withRu++;
					if (e.pos.has("noun")) {
						nouns++;
						if (g) withGender++;
					}
				}
				s.lemmas.clear();
				s.ru.clear();
				const total = Object.keys(lemmas).length;
				out.set(lang, {
					bundle: { lemmas, forms: Object.fromEntries(forms) },
					stats: {
						lemmas: total,
						forms: forms.length,
						ipa: total ? withIpa / total : 0,
						ru: total ? withRu / total : 0,
						gender: nouns ? withGender / nouns : 0,
					},
				});
			}
			return out;
		},
	};
}
