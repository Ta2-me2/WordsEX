import { defineContentScript } from "#imports";
import { attachAudioCollect } from "../adapters/audio/collect-page";
import { BRIDGE } from "../adapters/platforms/bridge";
import { post } from "../adapters/platforms/netflix/bridge";
import { createNetflixChrome } from "../adapters/platforms/netflix/controls";
import { createNetflixPlayer } from "../adapters/platforms/netflix/player";
import { createNetflixSource } from "../adapters/platforms/netflix/source";
import { netflixVideoId, watchVideoId } from "../adapters/platforms/video-url";
import { listenReplay } from "../adapters/replay";
import {
	extensionSettings,
	KNOWN_KEY,
	onSettingsChange,
	powerStore,
	WORDS_AT_KEY,
} from "../adapters/settings";
import { sendTabStatus } from "../adapters/tab-status";
import { cloudOf, loadTranslatorChoice } from "../adapters/translators/choice";
import {
	batchSizeOverride,
	createTranslatorPack,
} from "../adapters/translators/pack";
import { requestBridgeSync } from "../adapters/words/bridge-client";
import { createCollection } from "../core/collection";
import type { Cue } from "../core/cues";
import {
	DISPLAY_KEY,
	HOVER_PAUSE_KEY,
	loadDisplay,
	loadHoverPause,
} from "../core/display";
import { watchEpisode } from "../core/episode-status";
import { createKnown } from "../core/known";
import { mountOverlay } from "../core/overlay/mount";
import { mountPowerButton } from "../core/overlay/power";
import { createPowerState, pageSessionStorage } from "../core/power-state";
import { createScene } from "../core/scene";
import { startSession } from "../core/session";
import { createTranslation } from "../core/translate-runner";
import { translateWord } from "../core/word-card";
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
		// Вкл/выкл навсегда — общее для вкладок, E — только это видео (этап 3c).
		const tab = createPowerState({
			store: powerStore(),
			session: pageSessionStorage(),
			videoId: watchVideoId(netflixVideoId),
		});
		const db = createDbClient();
		// Один переводчик без ключа на вкладку: и фразам, и словам без статьи в попапе.
		const pack = createTranslatorPack();
		const choice = loadTranslatorChoice();
		const translation = createTranslation({
			pack,
			store: db,
			choice,
			position: () => player.currentMs(),
			retry: { online: () => navigator.onLine },
			batchSize: batchSizeOverride(),
		});
		const display = loadDisplay(extensionSettings(), (cb) =>
			onSettingsChange([DISPLAY_KEY], cb),
		);
		const hoverPause = loadHoverPause(extensionSettings(), (cb) =>
			onSettingsChange([HOVER_PAUSE_KEY], cb),
		);
		// Сохранённые слова: подсветка и ✓. Фон сообщает об изменениях ключом в storage.
		const collection = createCollection({ store: db, lookup: db });
		onSettingsChange([WORDS_AT_KEY], () => void collection.refresh());
		// Слова из Words (F10): только подсветка. Фон пишет KNOWN_KEY после импорта.
		const known = createKnown({ store: db });
		onSettingsChange([KNOWN_KEY], () => void known.refresh());
		// Мост к Words (М3): вернулся на вкладку — фон спросит Words, не изменились ли слова.
		document.addEventListener("visibilitychange", () => {
			if (document.visibilityState === "visible") void requestBridgeSync();
		});
		const overlay = mountOverlay(container, {
			nativeCss: ".player-timedtext{display:none!important}",
			translation: { control: translation, mode: tab.mode, display },
			words: {
				lookup: db,
				fallback: translateWord(pack),
				scene: createScene({ translator: () => cloudOf(choice), store: db }),
				collection,
				known: known.words,
			},
		});
		// Над «Skip Intro» и «Следующая серия»: их верх ~165 px над низом плеера в окне и на весь экран
		// (MacBook Air 13", скриншоты пользователя).
		const controls = mountPowerButton(
			container,
			tab,
			translation,
			"max(22%, 190px)",
		);
		const chrome = createNetflixChrome(container);
		chrome.placeButton(controls.button);
		chrome.onControls(overlay.setControls);
		setInterval(() => {
			// Другой фильм или сериал через каталог — Netflix строит `.watch-video` заново
			// (живая проверка 5a): оверлей, плашки и кнопка переезжают в новый плеер.
			const box = document.querySelector<HTMLElement>(".watch-video");
			if (box && box !== container) {
				container = box;
				overlay.moveTo(box);
				controls.moveTo(box);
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
		let release = () => {};
		let context: () => { videoKey?: string; cues: readonly Cue[] } = () => ({
			cues: [],
		});
		attachAudioCollect({
			player,
			video: () => video,
			release: () => release(),
			context: () => context(),
		});
		const session = startSession({
			player,
			overlay,
			tab,
			source: createNetflixSource(db),
			label: "Netflix, английская дорожка",
			translation,
			hoverPause,
			diary: db,
		});
		release = session.release;
		context = session.context;
		const { subtitles, replay } = session;
		listenReplay(replay);
		watchEpisode(
			{ enabled: tab.enabled, subtitles, translation },
			sendTabStatus,
		);
	},
});
