import { effect } from "@preact/signals";
import { defineContentScript } from "#imports";
import { attachAudioCollect } from "../adapters/audio/collect-page";
import { watchVideoId, youtubeVideoId } from "../adapters/platforms/video-url";
import { createYoutubeChrome } from "../adapters/platforms/youtube/controls";
import { createYoutubePlayer } from "../adapters/platforms/youtube/player";
import { createYoutubeSource } from "../adapters/platforms/youtube/source";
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
import { missingText, watchEpisode } from "../core/episode-status";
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

// Ждём элементы плеера: на SPA-странице они появляются не сразу.
function whenPlayer(): Promise<{
	video: HTMLVideoElement;
	container: HTMLElement;
}> {
	return new Promise((resolve) => {
		const timer = setInterval(() => {
			const container = document.getElementById("movie_player");
			const video = container?.querySelector("video");
			if (container && video) {
				clearInterval(timer);
				resolve({ video, container });
			}
		}, POLL_MS);
	});
}

export default defineContentScript({
	matches: ["*://*.youtube.com/*"],
	async main() {
		console.info("[Words EX] youtube.content");
		const { video, container } = await whenPlayer();
		const player = createYoutubePlayer(video, container);
		// Вкл/выкл навсегда — общее для вкладок, E — только это видео (этап 3c).
		const tab = createPowerState({
			store: powerStore(),
			session: pageSessionStorage(),
			videoId: watchVideoId(youtubeVideoId),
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
			nativeCss: ".ytp-caption-window-container{display:none!important}",
			translation: { control: translation, mode: tab.mode, display },
			words: {
				lookup: db,
				fallback: translateWord(pack),
				scene: createScene({ translator: () => cloudOf(choice), store: db }),
				collection,
				known: known.words,
			},
		});
		const chrome = createYoutubeChrome(container);
		// Над панелью плеера: ~35 px в окне, ~70 px с кнопками лайков на весь экран.
		const { button, notice } = mountPowerButton(
			container,
			tab,
			translation,
			"80px",
			true,
		);
		chrome.placeButton(button);
		chrome.onControls(overlay.setControls);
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
			source: createYoutubeSource(db),
			label: "YouTube, дорожка от людей или автосубтитры",
			translation,
			hoverPause,
			diary: db,
		});
		release = session.release;
		context = session.context;
		const { subtitles, replay } = session;
		listenReplay(replay);
		// Субтитров нет или сломались (F1): сказать в плеере, а не только в панели.
		effect(() => {
			const text = tab.enabled.value ? missingText(subtitles.value) : null;
			if (text) notice(`Words EX: ${text}`);
		});
		watchEpisode(
			{ enabled: tab.enabled, subtitles, translation },
			sendTabStatus,
		);
	},
});
