import type { UiLang } from "./i18n";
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
 * предлагает только их, `meaningsOf` другие не принимает. Остальные добавляет этап, на котором для
 * них заработает перевод (Я3, Я4a; решение пользователя 04.12.2026, п. 273).
 */
export const MEANINGS_READY: readonly LangCode[] = ["en", "ru"];

const displayNames = new Map<UiLang, Intl.DisplayNames>();

/** «German», «Немецкий» — на языке интерфейса, с заглавной: по-русски `Intl` отдаёт «немецкий». */
export function langName(code: LangCode, ui: UiLang): string {
	let names = displayNames.get(ui);
	if (!names) {
		names = new Intl.DisplayNames([ui], { type: "language" });
		displayNames.set(ui, names);
	}
	const name = names.of(code) ?? code.toUpperCase();
	return name.charAt(0).toLocaleUpperCase(ui) + name.slice(1);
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
