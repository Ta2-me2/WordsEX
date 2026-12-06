// Словари 27 языков (Я5, DECISIONS п. 268–272, 281) из того же дампа английского Викисловаря:
// чистая логика без файлов. Статьи языка дают леммы (значения — по-английски), IPA, род и формы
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
	sounds?: { ipa?: string }[];
	forms?: { form?: string; tags?: string[] }[];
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
	sense?: string;
	word?: string;
}

/** Пределы размера (бюджет — ≤ 8 МБ gzip на язык, ≤ 70 МБ всё вместе с английским). */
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
	/** Кандидатов в русские слова на слово языка, пока считаем частоту. */
	ruCandidates: 12,
};
const MAX_WORDS = 4;
const SHARDS = 16;

/** Откуда язык в дампе: хорватского нет, он — сербохорватский `sh` латиницей (п. 270). */
const SOURCE: Partial<Record<LangCode, string>> = { hr: "sh" };
/** Коды языка в таблицах переводов английских статей. */
const PIVOT_CODES: Partial<Record<LangCode, string[]>> = {
	hr: ["sh", "hr"],
	nb: ["nb", "no"],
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
	pos: Set<string>;
	/** Значения по части речи, каждой — не больше предела. */
	senses: Map<string, { pos: string; gloss: string }[]>;
	/** Написания статей с этим ключом: `Haus`; разные (`essen` и `Essen`) — написания нет. */
	heads: Set<string>;
	genders: Set<string>;
}

interface LangState {
	lemmas: Map<string, LemmaState>;
	/** Формы по частям: у финского форм больше, чем держит одна `Map` (2^24). */
	forms: Map<string, string | string[]>[];
	/** Слово языка → русские слова и сколько английских статей их связали. */
	ru: Map<string, Map<string, number>>;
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
			const seen = new Set<string>();
			for (const t of group) {
				const lang = byPivot.get(t.lang_code ?? t.code ?? "");
				// Русский словарь русских слов через английский не получает: это то же слово.
				if (!lang || lang === "ru" || !t.word) continue;
				const key = wordOf(lang, t.word);
				if (!key || seen.has(`${lang}:${key}`)) continue;
				seen.add(`${lang}:${key}`);
				const words = states.get(lang)?.ru;
				const counts = words?.get(key) ?? new Map<string, number>();
				for (const w of ru) {
					const n = counts.get(w);
					if (n !== undefined) counts.set(w, n + 1);
					else if (counts.size < LIMITS.ruCandidates) counts.set(w, 1);
				}
				words?.set(key, counts);
			}
		}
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
				(sense) =>
					!isFormOf(sense) && !isAltOf(sense) && glossOf(sense.glosses),
			);
			if (!meanings.length || !usable(lemma)) return;
			const live = meanings.filter((sense) => !hasTag(sense.tags, OLD_SENSE));
			const pos = entry.pos ?? "";
			const max = pos === "name" ? LIMITS.nameSenses : LIMITS.senses;
			const state: LemmaState = s.lemmas.get(lemma) ?? {
				pos: new Set(),
				senses: new Map(),
				heads: new Set(),
				genders: new Set(),
			};
			state.ipa ??= entry.sounds?.find((sound) => sound.ipa)?.ipa;
			state.pos.add(pos);
			const list = state.senses.get(pos) ?? [];
			for (const sense of live.length ? live : meanings) {
				const gloss = glossOf(sense.glosses);
				if (list.length < max && !list.some((x) => x.gloss === gloss))
					list.push({ pos, gloss });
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
						const list = resolve(form).filter(rich);
						if (list.length) forms.push([form, list]);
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
					const ru = [...(s.ru.get(key) ?? [])]
						.sort((a, b) => b[1] - a[1])
						.slice(0, LIMITS.ru)
						.map(([w]) => w);
					const senses: DictSense[] = firstSenses(
						[...e.senses.values()].flat(),
						rich(key) ? LIMITS.senses : LIMITS.bareSenses,
					).map((sense, i) => ({ ...sense, ru: i === 0 ? ru : [] }));
					const [head] = e.heads.size === 1 ? e.heads : [];
					const g = GENDER_ORDER.filter((x) => e.genders.has(x)).join("/");
					const entry: Omit<DictEntry, "lemma"> = {
						...(head && head !== key && head.toLowerCase() === key
							? { head }
							: {}),
						...(g ? { g } : {}),
						// У редкой леммы IPA нет: бюджет (у fi, pl, cs IPA почти у всех лемм).
						...(e.ipa && rich(key) ? { ipa: e.ipa } : {}),
						pos: [...e.pos],
						senses,
					};
					lemmas[key] = entry;
					if (entry.ipa) withIpa++;
					if (ru.length) withRu++;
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
