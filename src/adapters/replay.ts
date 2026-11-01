import { browser } from "#imports";

// Панель → вкладка: «Проиграть» в дневнике (F7). Вкладку панель уже знает.
const CHANNEL = "words-ex:replay";

/** В панели. Вкладку закрыли — кнопка погаснет со следующим статусом. */
export function sendReplay(tabId: number, videoKey: string, startMs: number) {
	browser.tabs
		.sendMessage(tabId, { channel: CHANNEL, videoKey, startMs })
		.catch(() => undefined);
}

/** В контент-скрипте. */
export function listenReplay(cb: (videoKey: string, startMs: number) => void) {
	browser.runtime.onMessage.addListener((msg) => {
		const req = msg as
			| { channel?: string; videoKey: string; startMs: number }
			| undefined;
		if (req?.channel === CHANNEL) cb(req.videoKey, req.startMs);
	});
}
