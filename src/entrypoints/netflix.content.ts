import { computed, effect, signal } from "@preact/signals";
import { defineContentScript } from "#imports";
import { attachAudioPrompt } from "../adapters/audio/audio-prompt-page";
import { attachAudioCollect } from "../adapters/audio/collect-page";
import { BRIDGE } from "../adapters/platforms/bridge";
import { watchLangPrefs } from "../adapters/platforms/lang-prefs";
import {
	type NetflixLangInfo,
	onMessage,
	post,
} from "../adapters/platforms/netflix/bridge";
import {
	createNetflixChrome,
	netflixEndShown,
} from "../adapters/platforms/netflix/controls";
import { createNetflixPlayer } from "../adapters/platforms/netflix/player";
import { createNetflixSource } from "../adapters/platforms/netflix/source";
import { netflixVideoId, watchVideoId } from "../adapters/platforms/video-url";
import { attachRatePrompt } from "../adapters/rate-prompt-page";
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
import { loadUiStrings } from "../adapters/ui-strings";
import { requestBridgeSync } from "../adapters/words/bridge-client";
import { createCollection } from "../core/collection";
import type { Cue } from "../core/cues";
import {
	CLEAN_SDH_KEY,
	DISPLAY_KEY,
	HOVER_PAUSE_KEY,
	KNOWN_HIGHLIGHT_KEY,
	loadCleanSdh,
	loadDisplay,
	loadHoverPause,
	loadKnownHighlight,
	loadPhrasePause,
	PHRASE_PAUSE_KEY,
} from "../core/display";
import {
	type EpisodeLang,
	playerNotices,
	watchEpisode,
} from "../core/episode-status";
import { loadMeanings, MEANINGS_KEY, meaningsLang } from "../core/i18n";
import { createKnown } from "../core/known";
import { mountOverlay } from "../core/overlay/mount";
import { mountPowerButton } from "../core/overlay/power";
import { createPowerState, pageSessionStorage } from "../core/power-state";
import { createScene } from "../core/scene";
import { startSession } from "../core/session";
import { loadSubtitleStyle, SUBTITLE_STYLE_KEY } from "../core/subtitle-style";
import { createTranslation } from "../core/translate-runner";
import { videoKey } from "../core/video";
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
		const videoId = watchVideoId(netflixVideoId);
		// Вкл/выкл навсегда — общее для вкладок, E — только это видео (этап 3c).
		const tab = createPowerState({
			store: powerStore(),
			session: pageSessionStorage(),
			videoId,
		});
		// Язык видео (F17, Я2b): изучаемые и выбор в панели уходят в MAIN — он выбирает дорожку,
		// а обратно присылает, что выбрал и что звучит.
		const { learning, chosen } = watchLangPrefs(
			"netflix",
			videoId,
			(id, prefs) =>
				post({ source: BRIDGE, type: "langs", videoId: id, ...prefs }),
		);
		const langInfo = signal<NetflixLangInfo | null>(null);
		onMessage((msg) => {
			if (msg.type === "lang") {
				const { source: _source, type: _type, ...info } = msg;
				langInfo.value = info;
			} else if (
				msg.type === "reset" &&
				langInfo.peek()?.videoId !== videoId.peek()
			)
				langInfo.value = null;
		});
		const lang = computed((): EpisodeLang | null => {
			const info = langInfo.value;
			const langs = learning.value;
			if (!info || !langs || info.videoId !== videoId.value) return null;
			const { original, speech } = info;
			return {
				videoKey: videoKey("netflix", info.videoId),
				current: info.lang,
				options: info.options,
				chosen: chosen.value,
				reason: info.reason,
				// Оригинал на изучаемом языке, а звучит дубляж — подсказка переключить озвучку.
				...(original &&
					speech &&
					original !== speech &&
					original !== info.lang &&
					langs.includes(original) && { original }),
			};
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
			onSettled: (videoKey, share) =>
				void ratePrompt.translated(videoKey, share).catch(() => undefined),
		});
		// Язык интерфейса (этап 27): панель поменяла — оверлей и кнопка перерисуются.
		void loadUiStrings("content");
		// Язык значений (27h): попап, объяснения и чат; перевод реплик берёт его из настроек переводчика.
		loadMeanings(extensionSettings(), (cb) =>
			onSettingsChange([MEANINGS_KEY], cb),
		);
		const display = loadDisplay(extensionSettings(), (cb) =>
			onSettingsChange([DISPLAY_KEY], cb),
		);
		const hoverPause = loadHoverPause(extensionSettings(), (cb) =>
			onSettingsChange([HOVER_PAUSE_KEY], cb),
		);
		const phrasePause = loadPhrasePause(extensionSettings(), (cb) =>
			onSettingsChange([PHRASE_PAUSE_KEY], cb),
		);
		// Сохранённые слова: подсветка и ✓. Фон сообщает об изменениях ключом в storage.
		const collection = createCollection({ store: db, lookup: db });
		// Слова из Words (F10): только подсветка. Фон пишет KNOWN_KEY после импорта.
		const known = createKnown({ store: db });
		onSettingsChange([KNOWN_KEY], () => void known.refresh());
		// Отмена ✓ гасит и слово из Words в `known`: перечитываем обе подсветки.
		onSettingsChange([WORDS_AT_KEY], () => {
			void collection.refresh();
			void known.refresh();
		});
		// Мост к Words (М3): вернулся на вкладку — фон спросит Words, не изменились ли слова.
		document.addEventListener("visibilitychange", () => {
			if (document.visibilityState === "visible") void requestBridgeSync();
		});
		// Редактор субтитров (27f): место и вид плашки — общие для всех видео.
		const look = loadSubtitleStyle(extensionSettings(), (cb) =>
			onSettingsChange([SUBTITLE_STYLE_KEY], cb),
		);
		const overlay = mountOverlay(container, {
			look,
			cleanSdh: loadCleanSdh(extensionSettings(), (cb) =>
				onSettingsChange([CLEAN_SDH_KEY], cb),
			),
			nativeCss: ".player-timedtext{display:none!important}",
			translation: { control: translation, mode: tab.mode, display },
			words: {
				lookup: db,
				fallback: translateWord(pack),
				scene: createScene({
					translator: (from) => cloudOf(choice, from),
					store: db,
					lang: () => meaningsLang.peek(),
				}),
				collection,
				known: known.words,
				knownHighlight: loadKnownHighlight(extensionSettings(), (cb) =>
					onSettingsChange([KNOWN_HIGHLIGHT_KEY], cb),
				),
			},
		});
		// Над «Skip Intro» и «Следующая серия»: их верх ~165 px над низом плеера в окне и на весь экран
		// (MacBook Air 13", скриншоты пользователя).
		let release = () => {};
		let context: () => { videoKey?: string; cues: readonly Cue[] } = () => ({
			cues: [],
		});
		// Конец серии — предложить записать аудио (27j).
		const audioPrompt = attachAudioPrompt({
			player,
			video: () => video,
			enabled: () => tab.enabled.peek(),
			context: () => context(),
			siteEnd: netflixEndShown,
			store: db,
		});
		// Конец видео — просьба оценить (этап 37c); место одно с плашкой записи, она важнее.
		const ratePrompt = attachRatePrompt({
			player,
			video: () => video,
			enabled: () => tab.enabled.peek(),
			videoKey: () => context().videoKey,
			siteEnd: netflixEndShown,
			busy: () => audioPrompt.view.peek() !== null,
		});
		const controls = mountPowerButton(
			container,
			tab,
			translation,
			"max(14%, 110px)",
			false,
			audioPrompt,
			undefined,
			ratePrompt,
		);
		const chrome = createNetflixChrome(container);
		chrome.placeButton(controls.button);
		chrome.onControls(overlay.setControls);
		chrome.onAskSpace?.(controls.setAskSpace);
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
		attachAudioCollect({
			player,
			video: () => video,
			release: () => release(),
			context: () => context(),
			onProgress: (p) => audioPrompt.progress(p),
		});
		const session = startSession({
			player,
			overlay,
			tab,
			source: createNetflixSource(db),
			label: "Netflix",
			translation,
			hoverPause,
			phrasePause,
			onSkip: controls.skip,
			diary: db,
		});
		release = session.release;
		context = session.context;
		const { subtitles, replay } = session;
		listenReplay(replay);
		// Нет дорожки на изучаемых языках (F17) — где выбрать язык; оригинал на изучаемом, а звучит
		// дубляж (п. 264) — переключить. Друг за другом, каждое — раз на видео (Я10a).
		const notices = playerNotices();
		effect(() => {
			if (!tab.enabled.value) return notices.reset();
			const now = lang.value;
			// Как раньше: языков дорожек нет — о субтитрах молчим.
			const subs = now?.options.length
				? subtitles.value
				: { kind: "waiting" as const };
			for (const text of notices(subs, now))
				controls.notice(`Words EX: ${text}`);
		});
		watchEpisode(
			{ enabled: tab.enabled, subtitles, translation, lang },
			sendTabStatus,
		);
	},
});
