import type { PublicPath } from "wxt/browser";
import { browser } from "#imports";
import {
	type Catalog,
	type CatalogLoader,
	loadUiLang,
	UI_LANG_KEY,
} from "../core/i18n";
import { isLangCode } from "../core/languages";
import { extensionSettings, onSettingsChange } from "./settings";

// Каталоги строк интерфейса (этап 30a, DECISIONS п. 296) лежат в `public/locales`. Страница
// расширения и фон читают файл сами; контент-скрипт на чужой странице файл расширения не
// прочтёт без `web_accessible_resources` — каталог ему отдаёт фон.

const CHANNEL = "words-ex:i18n";

/** Каталог языка файлом расширения: панель, фон, offscreen. */
export const fetchCatalog: CatalogLoader = async (lang) => {
	const res = await fetch(
		browser.runtime.getURL(`/locales/${lang}.json` as PublicPath),
	);
	if (!res.ok) throw new Error(`locales/${lang}.json: ${res.status}`);
	return (await res.json()) as Catalog;
};

/** Каталог языка у фона: контент-скрипты. */
export const askCatalog: CatalogLoader = async (lang) => {
	const catalog = (await browser.runtime.sendMessage({
		channel: CHANNEL,
		lang,
	})) as Catalog | null | undefined;
	if (!catalog) throw new Error(`фон не отдал каталог ${lang}`);
	return catalog;
};

/** Фон: отдаёт каталоги контент-скриптам. Регистрировать при старте фона, синхронно. */
export function serveCatalogs(): void {
	browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
		const req = msg as { channel?: string; lang?: unknown } | undefined;
		if (req?.channel !== CHANNEL) return;
		if (!isLangCode(req.lang)) {
			sendResponse(null);
			return;
		}
		fetchCatalog(req.lang).then(sendResponse, () => sendResponse(null));
		return true;
	});
}

/**
 * Язык интерфейса документа: из настроек, по умолчанию — язык браузера; смена — на лету.
 * Промис — первый язык с каталогом: панель ждёт его до первой отрисовки.
 */
export function loadUiStrings(where: "page" | "content"): Promise<void> {
	return loadUiLang(
		extensionSettings(),
		(cb) => onSettingsChange([UI_LANG_KEY], cb),
		{
			load: where === "page" ? fetchCatalog : askCatalog,
			browserLang: browser.i18n.getUILanguage(),
		},
	);
}
