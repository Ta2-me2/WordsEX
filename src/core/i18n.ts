import { effect, signal } from "@preact/signals";
import type { SettingsStore } from "./display";
import {
	isLangCode,
	isRtlUi,
	LANG_CODES,
	type LangCode,
	langOfCode,
	MEANINGS_READY,
} from "./languages";
import { isPseudo, type PseudoLang, pseudo } from "./pseudo";

// Язык интерфейса (этап 27, с этапа 30a — каталог строк, DECISIONS п. 296). Ключ — английская
// строка с именованными подстановками: `t("Translation: {by}", { by })`; английский интерфейс —
// сами ключи, другие языки — `public/locales/<язык>.json`. Одна английская строка с разным
// смыслом — контекст после `|`: `t("Stop|exit")`. Переводы слов и реплик — не интерфейс.

/** Язык интерфейса: язык Words с каталогом или псевдоязык проверки (только dev и E2E). */
export type UiLang = LangCode | PseudoLang;

export const UI_LANG_KEY = "words-ex:ui-lang";

export const DEFAULT_UI_LANG: LangCode = "en";

/**
 * Языки интерфейса с полным каталогом: их предлагает лист «Language». Порядок — по самоназванию: английский
 * первым, затем латиница («Bahasa Indonesia», «Čeština»…), греческий, кириллица и остальные письменности.
 */
export const UI_LANGS: readonly LangCode[] = [
	"en",
	"id",
	"cs",
	"da",
	"de",
	"es",
	"fr",
	"hr",
	"it",
	"hu",
	"nl",
	"nb",
	"pl",
	"pt",
	"ro",
	"fi",
	"sv",
	"vi",
	"tr",
	"el",
	"kk",
	"ru",
	"uk",
	"ka",
	"he",
	"ar",
	"hi",
	"th",
	"ko",
	"zh",
	"ja",
];

// Псевдоязык ловит строки мимо каталога (E2E «Э30a:»); в релизной сборке его нет.
// `?.` — модуль читают и тесты Playwright в Node, где `import.meta.env` нет.
const PSEUDO_ON = !!(import.meta.env?.DEV || import.meta.env?.WXT_E2E);

export const isUiLang = (v: unknown): v is UiLang =>
	(isLangCode(v) && UI_LANGS.includes(v)) ||
	(PSEUDO_ON && typeof v === "string" && isPseudo(v));

/** Текущий язык; один на документ. Компоненты Preact, читающие `t`, перерисуются при смене. */
export const uiLang = signal<UiLang>(DEFAULT_UI_LANG);

/** Формы по категориям `Intl.PluralRules` языка: `one`, `few`, `many`, `other`… */
export type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>>;

/** Каталог языка: ключ (английская строка) → перевод; у `plural` — формы. */
export type Catalog = Readonly<Record<string, string | PluralForms>>;

/** Подстановки `{имя}`. */
export type Vars = Readonly<Record<string, string | number>>;

/** Загруженные каталоги; английскому каталог не нужен — его строки и есть ключи. */
const catalogs = signal<ReadonlyMap<LangCode, Catalog>>(new Map());

export function registerCatalog(lang: LangCode, catalog: Catalog): void {
	const next = new Map(catalogs.peek());
	next.set(lang, catalog);
	catalogs.value = next;
}

export const hasCatalog = (lang: UiLang): boolean =>
	lang === "en" || isPseudo(lang) || catalogs.peek().has(lang as LangCode);

/** Английский текст ключа: без контекста после `|`. */
export const englishOf = (key: string): string => {
	const bar = key.indexOf("|");
	return bar < 0 ? key : key.slice(0, bar);
};

const fill = (text: string, vars: Vars | undefined): string =>
	vars
		? text.replace(/\{(\w+)\}/g, (all, name: string) =>
				name in vars ? String(vars[name]) : all,
			)
		: text;

const entryOf = (lang: UiLang, key: string) =>
	lang === "en" || isPseudo(lang) ? undefined : catalogs.value.get(lang)?.[key];

/** Надпись на текущем языке; нет в каталоге — английская. */
export function t(key: string, vars?: Vars): string {
	const lang = uiLang.value;
	const entry = entryOf(lang, key);
	const text = typeof entry === "string" ? entry : englishOf(key);
	return fill(isPseudo(lang) ? pseudo(text) : text, vars);
}

/** Та же строка на другом языке (этап 37): учебный перевод — на языке значений, а не интерфейса. */
export const textIn =
	(lang: LangCode) =>
	(key: string, vars?: Vars): string => {
		const entry = entryOf(lang, key);
		return fill(typeof entry === "string" ? entry : englishOf(key), vars);
	};

const rules = new Map<string, Intl.PluralRules>();

const pluralRule = (lang: string, n: number): Intl.LDMLPluralRule => {
	let r = rules.get(lang);
	if (!r) {
		r = new Intl.PluralRules(lang);
		rules.set(lang, r);
	}
	return r.select(n);
};

/**
 * Фраза с числом: `plural(n, "{n} line", "{n} lines")`. Ключ — вторая форма; в каталоге —
 * формы по категориям `Intl.PluralRules` языка. `{n}` подставляется сам.
 */
export function plural(
	n: number,
	one: string,
	other: string,
	vars?: Vars,
): string {
	const lang = uiLang.value;
	const entry = entryOf(lang, other);
	let text: string;
	if (entry && typeof entry === "object")
		text = entry[pluralRule(lang, n)] ?? entry.other ?? englishOf(other);
	else text = englishOf(pluralRule("en", n) === "one" ? one : other);
	return fill(isPseudo(lang) ? pseudo(text) : text, { n, ...vars });
}

/** Язык для `Intl` и `toLocaleString`: псевдоязык считает по-английски. */
export const intlLang = (): LangCode =>
	isPseudo(uiLang.value) ? "en" : uiLang.value;

/** «0.0123» → «0,0123» там, где дробная часть отделяется запятой. */
export function localDecimal(text: string): string {
	const sep =
		new Intl.NumberFormat(intlLang())
			.formatToParts(1.5)
			.find((p) => p.type === "decimal")?.value ?? ".";
	return sep === "." ? text : text.replace(".", sep);
}

/**
 * Язык интерфейса по настройке: сохранённый с каталогом; иначе язык браузера, если он есть среди
 * `UI_LANGS`; иначе английский.
 */
export function uiLangOf(saved: unknown, browserLang?: string): UiLang {
	if (isUiLang(saved)) return saved;
	const lang = langOfCode(browserLang);
	return lang && UI_LANGS.includes(lang) ? lang : DEFAULT_UI_LANG;
}

/** Достаёт каталог языка: страница расширения — файлом, контент-скрипт — у фона. */
export type CatalogLoader = (lang: LangCode) => Promise<Catalog>;

/**
 * Читает язык из настроек и подхватывает его смену на лету. Язык меняется, когда каталог уже
 * загружен: интерфейс не мигает английским. Каталог не пришёл — остаётся прежний язык.
 */
export function loadUiLang(
	store: SettingsStore | null,
	onChange?: (cb: () => void) => void,
	options: { load?: CatalogLoader; browserLang?: string } = {},
): Promise<void> {
	if (!store) return Promise.resolve();
	const apply = (lang: UiLang): void | Promise<void> => {
		if (hasCatalog(lang)) {
			uiLang.value = lang;
			return;
		}
		const code = lang as LangCode;
		if (!options.load) return;
		return options.load(code).then(
			(catalog) => {
				registerCatalog(code, catalog);
				uiLang.value = lang;
			},
			(error: unknown) =>
				console.warn(`[Words EX] каталог ${code} не загрузился`, error),
		);
	};
	const read = () =>
		store
			.get(UI_LANG_KEY)
			.catch(() => undefined)
			.then((saved) => apply(uiLangOf(saved, options.browserLang)));
	onChange?.(() => void read());
	return read();
}

/** Направление письма интерфейса (30b): ar, he и псевдоязык справа налево — `rtl`. */
export const uiDir = (lang: UiLang = uiLang.value): "rtl" | "ltr" =>
	isRtlUi(lang) ? "rtl" : "ltr";

/**
 * Корень интерфейса следует за языком: `dir` и `lang` (30b). Панель — `<html>`, оверлей, кнопка и
 * Practice — корень своего shadow DOM. Возвращает отписку.
 */
export function followUiLang(el: HTMLElement): () => void {
	return effect(() => {
		const lang = uiLang.value;
		el.dir = uiDir(lang);
		el.lang = isPseudo(lang) ? "en" : lang;
	});
}

/** «, ~160 MB» — сколько докачать языковых пакетов (Я3); не знаем или нечего — пусто. */
export function mbText(mb: number | undefined): string {
	if (!mb) return "";
	return t(", ~{mb} MB", { mb });
}

// Язык значений (этап 27h, «Meanings in» как в Words): на нём перевод реплик, значения в попапе,
// объяснения и чат ИИ, значения слов в Words. Английский — для тех, кто учит без перевода:
// реплика пересказывается простым английским. С блоком Я — код из 31 языка Words (`MEANINGS_READY`,
// с Я4a-2 — все).

export const MEANINGS_KEY = "words-ex:meanings";

export const DEFAULT_MEANINGS: LangCode = "ru";

export const isMeaningsLang = (v: unknown): v is LangCode =>
	isLangCode(v) && MEANINGS_READY.includes(v);

/** Язык значений из настройки: неизвестное и ещё не готовое — по умолчанию. */
export const meaningsOf = (v: unknown): LangCode =>
	isMeaningsLang(v) ? v : DEFAULT_MEANINGS;

/** Текущий язык значений документа; читает `loadMeanings`. */
export const meaningsLang = signal<LangCode>(DEFAULT_MEANINGS);

export function loadMeanings(
	store: SettingsStore | null,
	onChange?: (cb: () => void) => void,
): void {
	if (!store) return;
	const read = () =>
		store
			.get(MEANINGS_KEY)
			.catch(() => undefined)
			.then((saved) => {
				meaningsLang.value = meaningsOf(saved);
			});
	void read();
	onChange?.(() => void read());
}

// Изучаемые языки (блок Я, Я1): несколько из 31, по умолчанию английский. Видео берёт язык звука,
// если он среди них (Я2a); до того список только хранится.

export const LEARNING_KEY = "words-ex:learning";

export const DEFAULT_LEARNING: readonly LangCode[] = ["en"];

/** Изучаемые из настройки: только коды Words, без повторов, в порядке каталога; пусто — английский. */
export function learningOf(v: unknown): LangCode[] {
	const saved = new Set(Array.isArray(v) ? v.filter(isLangCode) : []);
	const list = LANG_CODES.filter((code) => saved.has(code));
	return list.length ? list : [...DEFAULT_LEARNING];
}

/** Изучаемые языки документа; читает `loadLearning`. */
export const learningLangs = signal<readonly LangCode[]>(DEFAULT_LEARNING);

export function loadLearning(
	store: SettingsStore | null,
	onChange?: (cb: () => void) => void,
): void {
	if (!store) return;
	const read = () =>
		store
			.get(LEARNING_KEY)
			.catch(() => undefined)
			.then((saved) => {
				learningLangs.value = learningOf(saved);
			});
	void read();
	onChange?.(() => void read());
}
