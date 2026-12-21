import type { LangCode } from "./languages";

// Флаги языков (этап 30b, DECISIONS п. 297): SVG из flag-icons 7.9.0 (MIT) в `public/flags/`,
// не эмодзи — Windows эмодзи-флаги не рисует. Страна — первая из `LanguageCatalog.flags` в Words:
// у языка нескольких стран флаг тот же, что Words показывает по умолчанию.

/** Код страны флага (ISO 3166-1, строчными) — имя файла `public/flags/<код>.svg`. */
export const FLAG_COUNTRY: Readonly<Record<LangCode, string>> = {
	ar: "sa",
	cs: "cz",
	da: "dk",
	de: "de",
	el: "gr",
	en: "gb",
	es: "es",
	fi: "fi",
	fr: "fr",
	he: "il",
	hi: "in",
	hr: "hr",
	hu: "hu",
	id: "id",
	it: "it",
	ja: "jp",
	ka: "ge",
	kk: "kz",
	ko: "kr",
	nb: "no",
	nl: "nl",
	pl: "pl",
	pt: "pt",
	ro: "ro",
	ru: "ru",
	sv: "se",
	th: "th",
	tr: "tr",
	uk: "ua",
	vi: "vn",
	zh: "cn",
};

/** Путь флага языка от корня расширения: страница расширения берёт его как есть. */
export const flagPath = (code: LangCode): string =>
	`/flags/${FLAG_COUNTRY[code]}.svg`;
