import { browser } from "#imports";
import type { EpisodeStatus } from "../core/episode-status";

// Статус вкладки для панели «Серия» (F12). Контент-скрипт не знает id своей вкладки,
// поэтому шлёт фону, а фон кладёт в `storage.session` под id отправителя: панель
// читает его оттуда и видит изменения через `onChanged`.
const CHANNEL = "words-ex:tab-status";

export const tabStatusKey = (tabId: number) => `words-ex:tab:${tabId}`;

/** Фон записал строку `usage`: панель перечитывает токены. */
export const USAGE_AT_KEY = "words-ex:usage-at";

/** В контент-скрипте. Фон спит или перезапускается — статус придёт со следующим изменением. */
export function sendTabStatus(status: EpisodeStatus) {
	browser.runtime
		.sendMessage({ channel: CHANNEL, status })
		.catch(() => undefined);
}

/** В фоне: статус — в `storage.session`, закрыли вкладку — убираем. */
export function serveTabStatus() {
	browser.runtime.onMessage.addListener((msg, sender) => {
		const req = msg as { channel?: string; status?: EpisodeStatus } | undefined;
		const tabId = sender.tab?.id;
		if (req?.channel !== CHANNEL || tabId === undefined) return;
		void browser.storage.session.set({ [tabStatusKey(tabId)]: req.status });
	});
	browser.tabs.onRemoved.addListener((tabId) => {
		void browser.storage.session.remove(tabStatusKey(tabId));
	});
}
