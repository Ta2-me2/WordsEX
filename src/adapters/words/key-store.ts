import { browser } from "#imports";
import { type KeyStore, saveKey } from "./key-marks";

/** Ключи в `chrome.storage.local`; замок Web Locks — один на панель и фон (тот же origin). */
export const keyStore: KeyStore = {
	get: (names) => browser.storage.local.get(names),
	set: (values) => browser.storage.local.set(values),
	lock: (job) => navigator.locks.request("words-ex:keys", job),
};

/** Из «Settings»: ключ введён, сменён или удалён (пустая строка). */
export const saveApiKey = (name: Parameters<typeof saveKey>[1], raw: string) =>
	saveKey(keyStore, name, raw);
