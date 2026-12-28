import { effect, signal } from "@preact/signals";
import { browser } from "#imports";
import { createCollection } from "../../../core/collection";
import type { Cue } from "../../../core/cues";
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
} from "../../../core/display";
import { missingText, watchEpisode } from "../../../core/episode-status";
import { decodeSubtitleBytes } from "../../../core/formats/text";
import {
	LEARNING_KEY,
	learningOf,
	loadMeanings,
	MEANINGS_KEY,
	meaningsLang,
	t,
} from "../../../core/i18n";
import type { Key } from "../../../core/keys";
import { createKnown } from "../../../core/known";
import type { LangCode } from "../../../core/languages";
import { alignOffset, nearCues, shiftPlayer } from "../../../core/offset";
import { mountOverlay } from "../../../core/overlay/mount";
import { mountPowerButton } from "../../../core/overlay/power";
import {
	createPowerState,
	pageSessionStorage,
} from "../../../core/power-state";
import { createScene } from "../../../core/scene";
import { startSession } from "../../../core/session";
import {
	loadSubtitleStyle,
	SUBTITLE_STYLE_KEY,
} from "../../../core/subtitle-style";
import { createTranslation } from "../../../core/translate-runner";
import { translateWord } from "../../../core/word-card";
import { createDbClient } from "../../../db/messages";
import { attachAudioPrompt } from "../../audio/audio-prompt-page";
import { attachAudioCollect } from "../../audio/collect-page";
import { attachRatePrompt } from "../../rate-prompt-page";
import { listenReplay } from "../../replay";
import {
	extensionSettings,
	KNOWN_KEY,
	onSettingsChange,
	powerStore,
	WORDS_AT_KEY,
} from "../../settings";
import { sendTabStatus } from "../../tab-status";
import { cloudOf, loadTranslatorChoice } from "../../translators/choice";
import {
	batchSizeOverride,
	createTranslatorPack,
} from "../../translators/pack";
import { loadUiStrings } from "../../ui-strings";
import { requestBridgeSync } from "../../words/bridge-client";
import { createHtml5Player } from "../html5-player";
import type { Catcher } from "./catcher";
import { createWebChrome } from "./chrome";
import { adOverMain } from "./detect";
import { videoBox } from "./dom";
import { listenDrop } from "./drop";
import {
	type FetchText,
	type Hello,
	MAX_SUBTITLE_BYTES,
	type PackAnswer,
	type PanelAnswer,
	type PanelCall,
	WEB,
	type WebMessage,
} from "./messages";
import { createNativeHider } from "./native";
import { createRelayPack, createWebPack } from "./pack";
import { createPinStore } from "./pins";
import { findPlayer } from "./players";
import { createWebSource } from "./source";

// Сессия «любого сайта» в кадре с главным видео (этапы Л3–Л4, DECISIONS п. 204, 215, 218–220): те же
// связи, что в `youtube.content.ts`, но источник — `createWebSource`, а плеер — общий HTML5. Оверлей и
// кнопка стоят в корне плеера (`findPlayer`), субтитры плеера прячет `createNativeHider`. Сбор аудио
// и плашка конца серии (Л6, DECISIONS п. 234) — только в главном кадре.

export interface WebSession {
	/** Главное видео сменилось: плеер, оверлей и источник переезжают на него. */
	videoChanged(next: HTMLVideoElement): void;
	/** Клавиша из другого кадра (Л4b): фон переслал её главному кадру. */
	press(key: Key): void;
	/** Кадр главный или нет (Л4b): не главный прячет оверлей и кнопку и не берёт клавиши. */
	setMain(main: boolean): void;
	/** Ход скачивания языкового пакета в верхней странице (Л4c). */
	packProgress(loaded: number): void;
	/** Просьба панели «Серия» (Л5): выбор дорожки, свой файл, сдвиг. */
	panel(body: PanelCall): Promise<PanelAnswer>;
}

/** Контейнер без позиционирования не удержит плашку: делаем его опорой для `position: absolute`. */
function anchor(box: HTMLElement): HTMLElement {
	if (getComputedStyle(box).position === "static")
		box.style.position = "relative";
	return box;
}

type Send = Omit<Extract<WebMessage, { op: "fetch" }>, "channel">;

const askBackground = (body: Send): Promise<FetchText | undefined> =>
	browser.runtime.sendMessage({ channel: WEB, ...body }) as Promise<
		FetchText | undefined
	>;

async function fetchFrame(url: string): Promise<string> {
	const res = await fetch(url);
	if (!res.ok) throw new Error(`кадр: ${res.status}`);
	const bytes = await res.arrayBuffer();
	if (bytes.byteLength > MAX_SUBTITLE_BYTES) throw new Error("слишком большой");
	return decodeSubtitleBytes(bytes);
}

export function startWebSession(deps: {
	hello: Hello;
	catcher: Catcher;
	/** Главное видео кадра сейчас. */
	main: () => HTMLVideoElement | null;
	/** Остальные `<video>` кадра: среди них ищем рекламу поверх главного. */
	others: () => HTMLVideoElement[];
	first: HTMLVideoElement;
}): WebSession {
	const { hello, catcher, main, others, first } = deps;
	let found = findPlayer(first);
	// Главное видео сейчас: скорость для сбора аудио и длина для плашки конца серии (Л6).
	let video = first;
	const player = createHtml5Player(first, {
		current() {
			const video = main();
			return !!video && adOverMain(videoBox(video), others().map(videoBox));
		},
		watch: (onChange) => void setInterval(onChange, 500),
	});
	const db = createDbClient();
	// Один переводчик без ключа на кадр: и фразам, и словам без статьи в попапе.
	// Плеер в чужом iframe: переводчик Chrome там запрещён политикой `translator` — переводит
	// верхняя страница вкладки (Л4c, DECISIONS п. 225).
	const relay = createRelayPack(
		(call) =>
			browser.runtime
				.sendMessage({ channel: WEB, ...call })
				.catch(() => undefined) as Promise<PackAnswer | undefined>,
	);
	const pack = createWebPack({
		local: createTranslatorPack(),
		relay,
		top: window === window.top,
	});
	const choice = loadTranslatorChoice();
	const translation = createTranslation({
		pack,
		store: db,
		choice,
		// Время субтитров: перевод идёт от места, которое сейчас видно на плашке (сдвиг Л5).
		position: () => shifted.currentMs(),
		retry: { online: () => navigator.onLine },
		batchSize: batchSizeOverride(),
		onSettled: (videoKey, share) =>
			void ratePrompt.translated(videoKey, share).catch(() => undefined),
	});
	void loadUiStrings("content");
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
	const collection = createCollection({ store: db, lookup: db });
	const known = createKnown({ store: db });
	onSettingsChange([KNOWN_KEY], () => void known.refresh());
	onSettingsChange([WORDS_AT_KEY], () => {
		void collection.refresh();
		void known.refresh();
	});
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible") void requestBridgeSync();
	});
	const look = loadSubtitleStyle(extensionSettings(), (cb) =>
		onSettingsChange([SUBTITLE_STYLE_KEY], cb),
	);
	let learning: readonly LangCode[] | null = null;
	const source = createWebSource({
		store: db,
		list: () => catcher.list(main()),
		onChange: catcher.onChange,
		fetchFrame,
		fetchBg: async (url) =>
			(await askBackground({ op: "fetch", url }).catch(() => undefined)) ?? {
				ok: false,
				status: 0,
				text: "",
				error: "фон не ответил",
			},
		durationMs: () => {
			const seconds = main()?.duration;
			return seconds && Number.isFinite(seconds) ? seconds * 1000 : 0;
		},
		meta: () => hello,
		pins: createPinStore(browser.storage.local),
		learning: () => learning,
	});
	// Изучаемые языки (F17, Я2b-2): по ним источник выбирает дорожку; пока не прочитаны — ждёт.
	const readLearning = () =>
		void extensionSettings()
			.get(LEARNING_KEY)
			.catch(() => undefined)
			.then((saved) => {
				learning = learningOf(saved);
				source.languagesChanged();
			});
	readLearning();
	onSettingsChange([LEARNING_KEY], readLearning);
	catcher.watchVideo(first);
	// Ядро живёт во «времени субтитров»: свой файл бывает сдвинут относительно видео (Л5, п. 228).
	// Плеер без сдвига остаётся у смены видео, Пробела и подгонки «эта реплика звучит сейчас».
	const shifted = shiftPlayer(player, () => source.offset.peek());

	const tab = createPowerState({
		store: powerStore(),
		session: pageSessionStorage(),
		videoId: source.videoId,
	});
	const overlay = mountOverlay(anchor(found.root), {
		look,
		cleanSdh: loadCleanSdh(extensionSettings(), (cb) =>
			onSettingsChange([CLEAN_SDH_KEY], cb),
		),
		// CSS известного плеера; у незнакомого его дополнит найденный элемент реплики (Л4).
		nativeCss: found.rule?.hideCss ?? "",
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

	// Кадр перестал быть главным (Л4b): всё как у выключенного, клавиши — новому главному.
	const suspended = signal(false);
	// Сбор аудио и плашку ведёт только главный кадр: фон шлёт их сообщения во все кадры (Л6).
	const accept = () => !suspended.peek();
	let release = () => {};
	let context: () => { videoKey?: string; cues: readonly Cue[] } = () => ({
		cues: [],
	});
	// Конец серии — предложить записать аудио (27j). Время — видео, без сдвига: «за 30 с до конца»
	// считается от длины видео (Л6).
	const audioPrompt = attachAudioPrompt({
		player,
		video: () => video,
		enabled: () => tab.enabled.peek() && !suspended.peek(),
		context: () => context(),
		store: db,
		accept,
	});

	// Конец видео — просьба оценить (этап 37c); место одно с плашкой записи, она важнее.
	const ratePrompt = attachRatePrompt({
		player,
		video: () => video,
		enabled: () => tab.enabled.peek() && !suspended.peek(),
		videoKey: () => context().videoKey,
		busy: () => audioPrompt.view.peek() !== null,
	});
	// Кнопка Words EX: в панели известного плеера или плавающая в углу (Л4).
	const controls = mountPowerButton(
		found.root,
		tab,
		translation,
		"60px",
		false,
		audioPrompt,
		undefined,
		ratePrompt,
	);
	const chrome = createWebChrome(found);
	chrome.placeButton(controls.button);
	chrome.onControls(overlay.setControls);
	chrome.onAskSpace?.(controls.setAskSpace);
	chrome.onChipShift?.(controls.setChipShift);
	const hider = createNativeHider({
		video: first,
		found,
		setCss: overlay.setNativeCss,
		tracks: () => source.loadedCues(),
		notice: controls.notice,
	});

	let nativeVisible = true;
	const applyNative = () => {
		const visible = nativeVisible || suspended.peek();
		overlay.setNative(visible);
		hider.set(!visible);
	};

	const session = startSession({
		player: shifted,
		overlay: {
			...overlay,
			// Субтитры плеера видны вместе с родными: выключено или своей дорожки нет.
			setNative(visible) {
				nativeVisible = visible;
				applyNative();
			},
		},
		acceptKey: () => !suspended.peek(),
		tab,
		source,
		label: "любой сайт, английская дорожка",
		translation,
		hoverPause,
		phrasePause,
		onSkip: controls.skip,
		diary: db,
	});
	listenReplay(session.replay);
	release = session.release;
	context = session.context;
	// «Собрать аудио» (F8): плеер со сдвигом — реплики во времени субтитров, перемотка во времени
	// видео (Л6, п. 234).
	attachAudioCollect({
		player: shifted,
		video: () => video,
		release: () => release(),
		context: () => context(),
		onProgress: (p) => audioPrompt.progress(p),
		accept,
	});
	effect(() => {
		const hidden = suspended.value;
		overlay.setHidden(hidden);
		controls.setHidden(hidden);
		chrome.setHidden(hidden);
		applyNative();
		if (hidden) session.release();
	});
	// Субтитров нет или сломались (F1): сказать в плеере, а не только в панели. Нет — можно дать свой
	// файл (Л5).
	effect(() => {
		const subtitles = session.subtitles.value;
		const text = tab.enabled.value ? missingText(subtitles) : null;
		if (!text) return;
		const hint =
			subtitles.kind === "none" ? t(" — drop a .srt file on the video") : "";
		controls.notice(`Words EX: ${text}${hint}`);
	});

	// Сдвиг поменялся: подсмотр и его пауза стояли по прежнему времени — снимаем (Л5).
	let firstOffset = true;
	effect(() => {
		source.offset.value;
		if (firstOffset) {
			firstOffset = false;
			return;
		}
		session.release();
	});

	// Панель «Серия» (Л5): дорожки, выбор и сдвиг этого кадра — фону, он кладёт в `storage.session`.
	// Кадр не главный — панели нечего показывать.
	let lastPanel = "";
	effect(() => {
		const state = suspended.value ? null : source.panel.value;
		const json = JSON.stringify(state);
		if (json === lastPanel) return;
		lastPanel = json;
		browser.runtime
			.sendMessage({ channel: WEB, op: "panel-state", state })
			.catch(() => undefined);
	});

	const say = (text: string) => controls.notice(`Words EX: ${text}`);
	async function takeFile(file: File) {
		if (file.size > MAX_SUBTITLE_BYTES) {
			say(t("file is too big"));
			return;
		}
		const text = decodeSubtitleBytes(await file.arrayBuffer());
		const got = await source.useFile(file.name, text);
		if (got.ok) say(t("subtitles from file: {cues} lines", { cues: got.cues }));
		else
			say(
				got.error === "no-video"
					? t("start the video first")
					: t("this is not a subtitles file"),
			);
	}
	// Свой файл перетаскиванием на видео (Л5).
	listenDrop(
		() => found.root,
		() => !suspended.peek(),
		(file) => void takeFile(file),
	);
	watchEpisode(
		{
			enabled: tab.enabled,
			subtitles: session.subtitles,
			translation,
		},
		sendTabStatus,
	);

	return {
		packProgress(loaded) {
			relay.progress(loaded);
		},
		async panel(body) {
			switch (body.call) {
				case "pick":
					await source.pick(body.hash);
					return { ok: true };
				case "file": {
					const got = await source.useFile(body.name, body.text);
					return got.ok ? { ok: true, cues: got.cues } : got;
				}
				case "clear-file":
					await source.clearFile();
					return { ok: true };
				case "offset":
					await source.setOffset(body.ms);
					return { ok: true };
				case "shift":
					await source.setOffset(source.offset.peek() + body.by);
					return { ok: true };
				case "near":
					return {
						ok: true,
						near: nearCues(session.context().cues, shifted.currentMs()).map(
							({ cue, now }) => ({
								id: cue.id,
								text: cue.text,
								startMs: cue.startMs,
								now,
							}),
						),
					};
				case "align": {
					const cue = session.context().cues.find((c) => c.id === body.cueId);
					if (!cue) return { ok: false, error: "no-cue" };
					// Время видео без сдвига: реплика должна начаться ровно сейчас.
					await source.setOffset(alignOffset(player.currentMs(), cue.startMs));
					return { ok: true };
				}
				default:
					return { ok: false, error: "unknown" };
			}
		},
		press(key) {
			if (suspended.peek()) return;
			// Пробел, не взятый навигацией: плеер его не получит (фокус не у него), а страница
			// прокрутилась бы — ставим или снимаем паузу, как плеер.
			if (!session.press(key) && key === "Space") {
				if (player.paused()) player.play();
				else player.pause();
			}
		},
		setMain(main) {
			suspended.value = !main;
		},
		videoChanged(next) {
			video = next;
			player.setVideo(next);
			const nextFound = findPlayer(next);
			if (nextFound.root !== found.root) {
				overlay.moveTo(anchor(nextFound.root));
				controls.moveTo(nextFound.root);
				chrome.moveTo(nextFound);
			}
			found = nextFound;
			hider.moveTo(next, nextFound);
			catcher.watchVideo(next);
			source.videoChanged();
		},
	};
}
