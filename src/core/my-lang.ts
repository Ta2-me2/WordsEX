import { UI_LANGS } from "./i18n";
import { type LangCode, langOfCode } from "./languages";

/**
 * Язык человека при новой установке (этап 37, DECISIONS п. 314): на нём и интерфейс, и перевод.
 * Язык Chrome, если это не английский; Chrome на английском — первый другой из языков, которые
 * человек указал в настройках Chrome; других нет — английский. Только из 31 языка Words.
 */
export function pickMyLang(
	browserLang: string | undefined,
	accepted: readonly string[],
): LangCode {
	for (const code of [browserLang, ...accepted]) {
		const lang = langOfCode(code);
		if (lang && lang !== "en" && UI_LANGS.includes(lang)) return lang;
	}
	return "en";
}
