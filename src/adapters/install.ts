import type { PublicPath } from "wxt/browser";
import { browser } from "#imports";
import { MEANINGS_KEY, UI_LANG_KEY } from "../core/i18n";
import { pickMyLang } from "../core/my-lang";

// Новая установка (этап 37): язык человека — сразу и в интерфейсе, и в переводе, и страница
// знакомства. Обновление ничего не меняет и не открывает.

export const openWelcome = () =>
	browser.tabs.create({
		url: browser.runtime.getURL("/welcome.html" as PublicPath),
	});

async function onInstalled(
	reason: string,
	browserLang: string,
	accepted: readonly string[],
): Promise<void> {
	if (reason !== "install") return;
	const lang = pickMyLang(browserLang, accepted);
	const saved = await browser.storage.local.get([UI_LANG_KEY, MEANINGS_KEY]);
	await browser.storage.local.set({
		[UI_LANG_KEY]: lang,
		[MEANINGS_KEY]: lang,
		...saved,
	});
	await openWelcome();
}

/** Регистрировать при старте фона, синхронно: событие приходит один раз. */
export function serveInstall(): void {
	// У каждого теста свой чистый профиль, то есть новая установка: в E2E событие подают сами тесты.
	if (import.meta.env.WXT_E2E) {
		Object.assign(globalThis, { wordsExInstalled: onInstalled });
		return;
	}
	browser.runtime.onInstalled.addListener(({ reason }) => {
		if (reason !== "install") return;
		browser.i18n
			.getAcceptLanguages()
			.catch(() => [])
			.then((accepted) =>
				onInstalled(reason, browser.i18n.getUILanguage(), accepted),
			)
			.catch((error: unknown) =>
				console.warn("[Words EX] знакомство не открылось", error),
			);
	});
}
