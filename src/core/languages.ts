import type { UiLang } from "./i18n";
import { isPseudo, PSEUDO, PSEUDO_RTL, pseudo } from "./pseudo";
import { parseTrackId } from "./video";

// Языки Words (блок Я, DECISIONS п. 262): 31 код из `LanguageCatalog.codes` в ../Words. Свои только
// коды: названия даёт `Intl.DisplayNames` на языке интерфейса, как в Words — система.

/** Порядок — как в `LanguageCatalog.codes`. Норвежский — `nb`, как в Words; Chrome его зовёт `no` (п. 265). */
export const LANG_CODES = [
	"ar",
	"cs",
	"da",
	"de",
	"el",
	"en",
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
] as const;

export type LangCode = (typeof LANG_CODES)[number];

const CODES: ReadonlySet<string> = new Set(LANG_CODES);

export const isLangCode = (v: unknown): v is LangCode =>
	typeof v === "string" && CODES.has(v);

/**
 * Языки, на которых уже работают значения: перевод реплик, попап, слова в Words. Лист «Language»
 * предлагает только их, `meaningsOf` другие не принимает. С Я4a-2 — все 31: облачный перевод знает
 * любую пару, попап берёт строку переводчика (п. 273, 278).
 */
export const MEANINGS_READY: readonly LangCode[] = LANG_CODES;

const displayNames = new Map<string, Intl.DisplayNames>();

/** Название как его даёт `Intl` на языке `ui`: по-русски «немецкий», по-немецки «Deutsch». */
function rawName(code: LangCode, ui: string): string {
	let names = displayNames.get(ui);
	if (!names) {
		names = new Intl.DisplayNames([ui], { type: "language" });
		displayNames.set(ui, names);
	}
	return names.of(code) ?? code.toUpperCase();
}

/** «German», «Немецкий» — на языке интерфейса, с заглавной: по-русски `Intl` отдаёт «немецкий». */
export function langName(code: LangCode, ui: UiLang): string {
	if (isPseudo(ui)) return pseudo(langName(code, "en"));
	const name = rawName(code, ui);
	return name.charAt(0).toLocaleUpperCase(ui) + name.slice(1);
}

/** Название посреди фразы — как его пишет сам язык: «English», «немецкий», «allemand». */
export function langNameInline(code: LangCode, ui: UiLang): string {
	if (isPseudo(ui)) return pseudo(langName(code, "en"));
	return rawName(code, ui);
}

/** Язык своим именем — так его ищут в списке, когда интерфейс на незнакомом языке: «Deutsch». */
export function selfName(code: UiLang): string {
	if (code === PSEUDO) return pseudo("Pseudo");
	if (code === PSEUDO_RTL) return pseudo("Pseudo RTL");
	return langName(code, code);
}

/** Коды по названию, которое человек прочтёт, а не по коду — как `sortedCodes` в Words. */
export function sortedCodes(ui: UiLang): LangCode[] {
	const collator = new Intl.Collator(ui);
	return [...LANG_CODES].sort((a, b) =>
		collator.compare(langName(a, ui), langName(b, ui)),
	);
}

const RTL: ReadonlySet<LangCode> = new Set(["ar", "he"]);

/** Пишется справа налево. Из 31 — только арабский и иврит. */
export const isRtl = (code: LangCode): boolean => RTL.has(code);

/** Направление строки на языке `code` (30b): строки клипа Practice — по нему, а не по интерфейсу. */
export const textDir = (code: LangCode = "en"): "rtl" | "ltr" =>
	isRtl(code) ? "rtl" : "ltr";

/** Интерфейс справа налево: ar, he и псевдоязык проверки RTL (30b). */
export const isRtlUi = (ui: UiLang): boolean =>
	ui === PSEUDO_RTL || (!isPseudo(ui) && isRtl(ui));

/** Стрелка «откуда → куда» по направлению письма: справа налево — «←». */
export const arrowOf = (ui: UiLang): string => (isRtlUi(ui) ? "←" : "→");

// Старые и чужие коды тех же языков: YouTube отдаёт иврит как `iw`, Chrome норвежский — `no`.
const ALIASES: Readonly<Record<string, LangCode>> = {
	iw: "he",
	in: "id",
	no: "nb",
	nn: "nb",
};

/** Код площадки → язык Words: `de-DE` → `de`, `zh-Hans` → `zh`, `iw` → `he`; не из Words — `null`. */
export function langOfCode(code: string | undefined): LangCode | null {
	const base = code?.trim().toLowerCase().split(/[-_]/)[0] ?? "";
	const lang = ALIASES[base] ?? base;
	return isLangCode(lang) ? lang : null;
}

/** Язык дорожки по `trackKey` (`youtube:abc:de.human`, `en-us.asr` → `en`); не из Words — `null`. */
export function langOfTrackKey(key: string | undefined): LangCode | null {
	if (!key) return null;
	return langOfCode(parseTrackId(key.slice(key.lastIndexOf(":") + 1))?.lang);
}

/** Пара перевода (Я3): язык дорожки → язык значений. */
export interface LangPair {
	from: LangCode;
	to: LangCode;
}

export const pairKey = (pair: LangPair): string => `${pair.from}-${pair.to}`;

/** Код для Chrome Translator: норвежский Chrome знает как `no`, остальные — как в Words (п. 265). */
export const chromeCode = (code: LangCode): string =>
	code === "nb" ? "no" : code;

// Грузинского и казахского у Chrome нет ни в одной паре (Я0a, п. 265).
const CHROME_NEVER: ReadonlySet<LangCode> = new Set(["ka", "kk"]);

/** Пакет «язык ↔ английский» в профиле Chrome — 77–80 МБ (Я0a, п. 265). */
export const PACK_MB = 80;

/** Chrome эту пару не переводит, `availability()` спрашивать незачем. */
export const chromeNever = (pair: LangPair): boolean =>
	CHROME_NEVER.has(pair.from) || CHROME_NEVER.has(pair.to);

// Языки значений, где от рода говорящего меняются глаголы, прилагательные или причастия
// («я устал / устала», «je suis fatigué / fatiguée»); в тайском — вежливые частицы (Я4a).
const GENDERED: ReadonlySet<LangCode> = new Set([
	"ar",
	"cs",
	"el",
	"es",
	"fr",
	"he",
	"hi",
	"hr",
	"it",
	"pl",
	"pt",
	"ro",
	"ru",
	"th",
	"uk",
]);

/** Перевод на этот язык зависит от пола говорящего: промпту нужен список персонажей с полом. */
export const isGendered = (code: LangCode): boolean => GENDERED.has(code);

// Пишутся латиницей: для них правило «латиница — только в именах» бессмысленно.
const LATIN: ReadonlySet<LangCode> = new Set([
	"cs",
	"da",
	"de",
	"en",
	"es",
	"fi",
	"fr",
	"hr",
	"hu",
	"id",
	"it",
	"nb",
	"nl",
	"pl",
	"pt",
	"ro",
	"sv",
	"tr",
	"vi",
]);

/** Язык пишется латиницей. */
export const isLatinScript = (code: LangCode): boolean => LATIN.has(code);

/** «German → Russian» — пара на языке интерфейса. */
export const pairName = (pair: LangPair, ui: UiLang): string =>
	`${langName(pair.from, ui)} ${arrowOf(ui)} ${langName(pair.to, ui)}`;
