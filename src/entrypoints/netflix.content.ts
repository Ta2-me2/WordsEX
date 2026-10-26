import { defineContentScript } from "#imports";
import { BRIDGE } from "../adapters/platforms/bridge";
import { post } from "../adapters/platforms/netflix/bridge";
import { createNetflixChrome } from "../adapters/platforms/netflix/controls";
import { createNetflixPlayer } from "../adapters/platforms/netflix/player";
import { createNetflixSource } from "../adapters/platforms/netflix/source";
import { extensionSettings } from "../adapters/settings";
import { sendTabStatus } from "../adapters/tab-status";
import { loadTranslatorChoice } from "../adapters/translators/choice";
import {
	batchSizeOverride,
	createTranslatorPack,
} from "../adapters/translators/pack";
import { loadDisplay } from "../core/display";
import { watchEpisode } from "../core/episode-status";
import { mountOverlay } from "../core/overlay/mount";
import { mountPowerMenu } from "../core/overlay/power";
import { startSession } from "../core/session";
import { loadTabState, pageSessionStorage } from "../core/tab-state";
import { createTranslation } from "../core/translate-runner";
import { createDbClient } from "../db/messages";

const POLL_MS = 250;

// Ждём плеер: на SPA-странице он появляется только на /watch.
// `.watch-video` — тот же элемент, что Netflix разворачивает на весь экран (разведка 2a).
function whenPlayer(): Promise<{
	video: HTMLVideoElement;
	container: HTMLElement;
}> {
	return new Promise((resolve) => {
		const timer = setInterval(() => {
			const container = document.querySelector<HTMLElement>(".watch-video");
			const video = container?.querySelector("video");
			if (container && video) {
				clearInterval(timer);
				resolve({ video, container });
			}
		}, POLL_MS);
	});
}

export default defineContentScript({
	matches: ["*://*.netflix.com/*"],
	async main() {
		console.info("[Words EX] netflix.content");
		const found = await whenPlayer();
		let { video, container } = found;
		const player = createNetflixPlayer(video, (op, ms) =>
			post({ source: BRIDGE, type: "cmd", op, ms }),
		);
		const tab = loadTabState(pageSessionStorage());
		const db = createDbClient();
		const translation = createTranslation({
			pack: createTranslatorPack(),
			store: db,
			choice: loadTranslatorChoice(),
			position: () => player.currentMs(),
			retry: { online: () => navigator.onLine },
			batchSize: batchSizeOverride(),
		});
		const display = loadDisplay(extensionSettings());
		const overlay = mountOverlay(container, {
			nativeCss: ".player-timedtext{display:none!important}",
			translation: { control: translation, mode: tab.mode, display },
		});
		// Над «Skip Intro» и «Следующая серия»: их верх ~165 px над низом плеера в окне и на весь экран
		// (MacBook Air 13", скриншоты пользователя).
		const menu = mountPowerMenu(
			container,
			tab,
			{ ...translation, display },
			"max(22%, 190px)",
		);
		const chrome = createNetflixChrome(container);
		chrome.placeButton(menu.button);
		setInterval(() => {
			// Другой фильм или сериал через каталог — Netflix строит `.watch-video` заново
			// (живая проверка 5a): оверлей, меню и кнопка переезжают в новый плеер.
			const box = document.querySelector<HTMLElement>(".watch-video");
			if (box && box !== container) {
				container = box;
				overlay.moveTo(box);
				menu.moveTo(box);
				chrome.moveTo(box);
				if (import.meta.env.DEV)
					console.info("[Words EX] новый плеер на странице");
			}
			// Новая серия — новый `<video>` в div с id серии (разметка 3a): переключаем плеер на него.
			const next = container.querySelector("video");
			if (!next || next === video) return;
			video = next;
			if (import.meta.env.DEV)
				console.info("[Words EX] новый <video> на странице");
			player.setVideo(next);
		}, POLL_MS);
		const { subtitles } = startSession({
			player,
			overlay,
			tab,
			source: createNetflixSource(db),
			label: "Netflix, английская дорожка",
			translation,
		});
		watchEpisode(
			{ enabled: tab.enabled, subtitles, translation },
			sendTabStatus,
		);
	},
});
