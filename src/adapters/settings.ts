import { browser } from "#imports";
import type { SettingsStore } from "../core/display";

/** Ключ Anthropic (SPEC §5): не шифруется, читает его только фон. Поле ввода — этап 7b. */
export const ANTHROPIC_KEY = "words-ex:anthropic-key";

/** Настройки в `chrome.storage.local` (SPEC §5): общие для всех вкладок и сайтов. */
export const extensionSettings = (): SettingsStore => ({
	get: async (key) => (await browser.storage.local.get(key))[key],
	set: (key, value) => browser.storage.local.set({ [key]: value }),
});
