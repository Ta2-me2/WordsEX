import { computed, effect, signal } from "@preact/signals";
import { defineContentScript } from "#imports";
import { attachAudioPrompt } from "../adapters/audio/audio-prompt-page";
import { attachAudioCollect } from "../adapters/audio/collect-page";
import { BRIDGE, postBridge } from "../adapters/platforms/bridge";
import {
	chosenLang,
	VIDEO_LANGS_KEY,
	type VideoLangs,
	videoLangsOf,
} from "../adapters/platforms/video-langs";
import { watchVideoId, youtubeVideoId } from "../adapters/platforms/video-url";
import { watchCaptions } from "../adapters/platforms/youtube/captions-client";
import { createYoutubeChrome } from "../adapters/platforms/youtube/controls";
import { createYoutubePlayer } from "../adapters/platforms/youtube/player";
import { mountPracticeButton } from "../adapters/platforms/youtube/practice-button";
import { createPracticePage } from "../adapters/platforms/youtube/practice-page";
import {
	type BridgeMessage,
	createYoutubeSource,
} from "../adapters/platforms/youtube/source";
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
import { addPracticeTime } from "../adapters/words/time-client";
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
} from "../core/display";
import {
	type EpisodeLang,
	missingText,
	originalText,
	watchEpisode,
} from "../core/episode-status";
import {
	LEARNING_KEY,
	learningOf,
	loadMeanings,
	loadUiLang,
	MEANINGS_KEY,
	meaningsLang,
	t,
	UI_LANG_KEY,
} from "../core/i18n";
import { createKnown } from "../core/known";
import type { LangCode } from "../core/languages";
import { mountOverlay } from "../core/overlay/mount";
import type { PopupWords } from "../core/overlay/popup";
import { mountPowerButton } from "../core/overlay/power";
import { createPowerState, pageSessionStorage } from "../core/power-state";
import { buildDeck, videoDuration } from "../core/practice/deck";
import { keepDiary } from "../core/practice/diary";
import { createProgress } from "../core/practice/progress";
import {
	createPracticeSettings,
	PRACTICE_KEY,
} from "../core/practice/settings";
import type { Muted } from "../core/practice/sounds";
import { keepTime } from "../core/practice/time";
import { mountPracticePanel } from "../core/practice/ui/mount";
import {
	createPracticePopup,
	type PracticePopup,
} from "../core/practice/ui/popup";
import { createScene } from "../core/scene";
import { startSession } from "../core/session";
import { loadSubtitleStyle, SUBTITLE_STYLE_KEY } from "../core/subtitle-style";
import { createTranslation } from "../core/translate-runner";
import { videoKey } from "../core/video";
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
		const videoId = watchVideoId(youtubeVideoId);
		// Страница занята игрой Practice (F16).
		const practice = signal(false);
		const tab = createPowerState({
			store: powerStore(),
			session: pageSessionStorage(),
			videoId,
		});
		// Язык видео (F17, Я2a): изучаемые и выбор в панели уходят в MAIN — он выбирает дорожку.
		const learning = signal<readonly LangCode[] | null>(null);
		const videoLangs = signal<VideoLangs | null>(null);
		const readLangs = () => {
			const settings = extensionSettings();
			void settings
				.get(LEARNING_KEY)
				.catch(() => undefined)
				.then((v) => {
					learning.value = learningOf(v);
				});
			void settings
				.get(VIDEO_LANGS_KEY)
				.catch(() => undefined)
				.then((v) => {
					videoLangs.value = videoLangsOf(v);
				});
		};
		readLangs();
		onSettingsChange([LEARNING_KEY, VIDEO_LANGS_KEY], readLangs);
		const chosen = computed(() => {
			const id = videoId.value;
			const all = videoLangs.value;
			return id !== null && all
				? chosenLang(all, videoKey("youtube", id))
				: null;
		});
		effect(() => {
			const id = videoId.value;
			const langs = learning.value;
			const pick = chosen.value;
			if (id === null || !langs || !videoLangs.value) return;
			postBridge<BridgeMessage>({
				source: BRIDGE,
				type: "langs",
				videoId: id,
				learning: langs,
				chosen: pick,
			});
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
		// Язык интерфейса (этап 27): панель поменяла — оверлей и кнопка перерисуются.
		loadUiLang(extensionSettings(), (cb) =>
			onSettingsChange([UI_LANG_KEY], cb),
		);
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
		const scene = createScene({
			translator: () => cloudOf(choice),
			store: db,
			lang: () => meaningsLang.peek(),
		});
		const words: PopupWords = {
			lookup: db,
			fallback: translateWord(pack),
			scene,
			collection,
			known: known.words,
			knownHighlight: loadKnownHighlight(extensionSettings(), (cb) =>
				onSettingsChange([KNOWN_HIGHLIGHT_KEY], cb),
			),
		};
		const overlay = mountOverlay(container, {
			look,
			cleanSdh: loadCleanSdh(extensionSettings(), (cb) =>
				onSettingsChange([CLEAN_SDH_KEY], cb),
			),
			nativeCss: ".ytp-caption-window-container{display:none!important}",
			translation: { control: translation, mode: tab.mode, display },
			words,
		});
		const chrome = createYoutubeChrome(container);
		// Над панелью плеера: ~35 px в окне, ~70 px с кнопками лайков на весь экран.
		let release = () => {};
		let context: () => { videoKey?: string; cues: readonly Cue[] } = () => ({
			cues: [],
		});
		// Конец серии — предложить записать аудио (27j).
		const audioPrompt = attachAudioPrompt({
			player,
			video: () => video,
			enabled: () => tab.enabled.peek() && !practice.peek(),
			context: () => context(),
			store: db,
		});
		const { button, notice, setAskSpace } = mountPowerButton(
			container,
			tab,
			translation,
			"80px",
			true,
			audioPrompt,
		);
		chrome.placeButton(button);
		chrome.onControls(overlay.setControls);
		chrome.onAskSpace?.(setAskSpace);
		const collect = attachAudioCollect({
			player,
			video: () => video,
			release: () => release(),
			context: () => context(),
			onProgress: (p) => audioPrompt.progress(p),
			blocked: () =>
				practice.peek() ? t("Practice is open", "открыта Practice") : null,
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
			practice,
			acceptKey: () => !practice.peek(),
		});
		release = session.release;
		context = session.context;
		const { subtitles, replay } = session;
		listenReplay(replay);
		// Practice (F16): кнопка не зависит от кнопки Words EX, нужна только дорожка.
		const captions = watchCaptions(videoId);
		// Язык видео для панели (F17): из того же выбора, что у MAIN.
		const lang = computed((): EpisodeLang | null => {
			const now = captions.value;
			const langs = learning.value;
			if (!now || !langs) return null;
			const original =
				now.original &&
				now.speechLang &&
				now.original !== now.speechLang &&
				now.original !== now.lang &&
				langs.includes(now.original)
					? now.original
					: undefined;
			return {
				videoKey: videoKey("youtube", now.videoId),
				current: now.lang ?? null,
				options: now.options,
				chosen: chosen.value,
				reason: now.reason,
				...(original && { original }),
			};
		});
		// Субтитров нет или сломались (F1): сказать в плеере, а не только в панели.
		effect(() => {
			const text =
				tab.enabled.value && !practice.value
					? missingText(subtitles.value, lang.value)
					: null;
			if (text) notice(`Words EX: ${text}`);
		});
		// Оригинал на изучаемом языке, а звучит дубляж (п. 264): подсказать переключить озвучку.
		let hinted: string | null = null;
		effect(() => {
			const text =
				tab.enabled.value && !practice.value ? originalText(lang.value) : null;
			const key = text && `${lang.value?.videoKey}:${text}`;
			if (!text || key === hinted) return;
			hinted = key;
			notice(`Words EX: ${text}`);
		});
		const practiceSettings = createPracticeSettings(extensionSettings(), (cb) =>
			onSettingsChange([PRACTICE_KEY], cb),
		);
		const practiceDeck = (muted: Muted, fromMs?: number) => {
			const { cues, words } = session.context();
			const { level, repeats } = practiceSettings.value.peek();
			const now = captions.peek();
			const durationMs = videoDuration(
				video.duration * 1000,
				now?.durationMs ?? 0,
			);
			return buildDeck({
				cues,
				muted,
				...(words && { words }),
				...(durationMs && { durationMs }),
				...(fromMs !== undefined && { fromMs }),
				level,
				repeats,
				asr: now?.kind === "asr",
			});
		};
		// На выключенном расширении после SPA-перехода здесь ещё дорожка прежнего видео.
		const practiceKey = computed(() => {
			const now = subtitles.value;
			const id = videoId.value;
			return now.kind === "track" &&
				id !== null &&
				now.videoKey === videoKey("youtube", id)
				? now.trackKey
				: null;
		});
		// ИИ в игре (Д6): без ключа пунктов нет.
		const hasKey = computed(() => choice.value.kind === "cloud");
		// Один на вкладку, с первого входа: снять его слушатели нельзя.
		let practicePopup: PracticePopup | null = null;
		const page = createPracticePage({
			container,
			player,
			videoId,
			active: practice,
			blocked: () =>
				collect.running()
					? t("Stop collecting audio first", "Сначала остановите сбор аудио")
					: null,
			notice,
			title: () => captions.peek()?.title ?? "",
			blurHeight: computed(() => practiceSettings.value.value.blurHeight),
			setBlurHeight: (blurHeight) => practiceSettings.set({ blurHeight }),
			mountPanel: ({ onStop, runner, blur }) => {
				const now = captions.peek();
				const progress = createProgress({
					store: db,
					trackKey: practiceKey,
					runner,
					blur,
				});
				keepDiary({
					runner,
					store: db,
					track: () => {
						const trackKey = practiceKey.peek();
						const now = subtitles.peek();
						return trackKey !== null && now.kind === "track"
							? { videoKey: now.videoKey, trackKey }
							: null;
					},
					cues: () => session.context().cues,
				});
				const time = keepTime({
					runner,
					add: addPracticeTime,
					native: () => meaningsLang.peek(),
					send: () => void requestBridgeSync(),
				});
				practicePopup ??= createPracticePopup(words, translation);
				const panel = mountPracticePanel({
					title: now?.title ?? "",
					subtitles,
					asr: now?.kind === "asr",
					// Поют на другом языке, чем субтитры (S1): только если язык выбран в панели.
					...(now?.speechLang &&
						now.lang &&
						now.speechLang !== now.lang && { speechLang: now.speechLang }),
					deck: practiceDeck,
					settings: practiceSettings,
					runner,
					progress,
					translation,
					popup: practicePopup,
					ai: { scene, ready: hasKey },
					blur,
					onStop,
				});
				return {
					...panel,
					destroy() {
						time.destroy();
						progress.destroy();
						panel.destroy();
					},
				};
			},
		});
		mountPracticeButton({
			visible: computed(() => !!captions.value?.kind),
			active: practice,
			onClick: () => {
				// Жест: пакет Chrome можно качать только сейчас, до `await` входа (F14).
				if (!collect.running()) translation.gesture();
				void page.enter();
			},
		});
		watchEpisode(
			{ enabled: tab.enabled, subtitles, translation, lang },
			sendTabStatus,
		);
	},
});
