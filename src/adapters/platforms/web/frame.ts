import { browser } from "#imports";
import { listenKeys } from "../../../core/keys";
import { servePageRing } from "../../audio/page-ring";
import { powerStore } from "../../settings";
import { createTranslatorPack } from "../../translators/pack";
import { createCatcher } from "./catcher";
import {
	isNewVideo,
	pickMainStable,
	shouldRelay,
	type VideoIdentity,
	type VideoInfo,
} from "./detect";
import { videoInfo } from "./dom";
import { type Hello, WEB, type WebMessage } from "./messages";
import { createPackHost } from "./pack";
import { startWebSession, type WebSession } from "./session";

// Кадр «любого сайта» (этап Л3, DECISIONS п. 204, 215). Скрипт стоит в каждом кадре вкладки
// включённого сайта: верхняя страница получает его от регистрации, остальные кадры — от фона
// (`executeScript` с `allFrames`). Каждый кадр следит за своими `<video>` и сообщает фону главное;
// сессию (оверлей, клавиши, источник) запускает только кадр с самым большим видео.

interface WebState {
	rescan(): void;
}

declare global {
	interface Window {
		__wordsExWeb?: WebState;
	}
}

type Body = WebMessage extends infer M
	? M extends unknown
		? Omit<M, "channel">
		: never
	: never;

const send = <T>(body: Body): Promise<T | undefined> =>
	browser.runtime
		.sendMessage({ channel: WEB, ...body })
		.catch(() => undefined) as Promise<T | undefined>;

const RESCAN_MS = 300;
const POLL_MS = 2000;
const REPORT_MS = 150;

export function startWebFrame() {
	// Повторная вставка (новый iframe, клик по кнопке): второй экземпляр не нужен.
	if (window.__wordsExWeb) {
		window.__wordsExWeb.rescan();
		return;
	}
	// Флаг ставим до первого `await`: вторая вставка не должна запустить второй экземпляр.
	window.__wordsExWeb = { rescan() {} };
	void boot();
}

async function boot() {
	const hello = await send<Hello>({ op: "hello" });
	// Сайт не включён: следов в нём не оставляем, включение позже вставит скрипт заново.
	if (!hello?.enabled) {
		delete window.__wordsExWeb;
		return;
	}

	// Кольцо звука «поделиться вкладкой» для кадра плеера живёт здесь (Л6): в чужом iframe его не открыть.
	if (window === window.top) servePageRing();

	// Верхняя страница переводит за кадры чужих доменов: у неё переводчик Chrome разрешён (Л4c).
	const host =
		window === window.top
			? createPackHost(createTranslatorPack(), (to, loaded) => {
					void send({ op: "pack-progress", to, loaded });
				})
			: null;

	const catcher = createCatcher();
	let videos: HTMLVideoElement[] = [];
	let main: HTMLVideoElement | null = null;
	let mainFrameId: number | null = null;
	let session: WebSession | null = null;
	let identity: VideoIdentity | null = null;
	let lastReport = "";
	let reportTimer: ReturnType<typeof setTimeout> | undefined;
	let rescanTimer: ReturnType<typeof setTimeout> | undefined;
	const ids = new WeakMap<HTMLVideoElement, number>();
	let nextId = 1;
	const idOf = (video: HTMLVideoElement) => {
		let id = ids.get(video);
		if (id === undefined) {
			id = nextId++;
			ids.set(video, id);
		}
		return id;
	};

	/** Кадр главный и главное видео есть: запускаем сессию один раз. */
	function maybeStart() {
		if (session || !main || hello?.frameId !== mainFrameId) return;
		session = startWebSession({
			hello,
			catcher,
			main: () => main,
			others: () => videos.filter((video) => video !== main),
			first: main,
		});
	}

	function setMainFrame(id: number | null) {
		mainFrameId = id;
		// Перестал быть главным — прячется и не берёт клавиши; стал снова — всё возвращается (Л4b).
		session?.setMain(id === hello?.frameId);
		maybeStart();
	}

	function report(info: VideoInfo | null) {
		// Фону нужны только размер и длина: пауза и адрес меняются часто и для выбора кадра не важны.
		const wire = info && { ...info, paused: true, src: "" };
		const json = JSON.stringify(wire);
		if (json === lastReport) return;
		lastReport = json;
		clearTimeout(reportTimer);
		reportTimer = setTimeout(async () => {
			const answer = await send<{ mainFrameId: number | null }>({
				op: "video",
				video: wire,
			});
			if (!answer) {
				lastReport = "";
				return;
			}
			setMainFrame(answer.mainFrameId);
		}, REPORT_MS);
	}

	function scan() {
		videos = [...document.querySelectorAll("video")];
		const infos = videos.map(videoInfo);
		const index = pickMainStable(infos, main ? videos.indexOf(main) : -1);
		main = videos[index] ?? null;
		const info = infos[index];
		if (main && info) {
			const next: VideoIdentity = {
				el: idOf(main),
				src: info.src,
				durationSec: info.durationSec,
			};
			if (isNewVideo(identity, next) && session) session.videoChanged(main);
			identity = next;
		}
		report(info ?? null);
		maybeStart();
	}

	const rescanSoon = () => {
		clearTimeout(rescanTimer);
		rescanTimer = setTimeout(scan, RESCAN_MS);
	};

	// «Навсегда» (общее для всех плееров): без него стрелки и Пробел из других кадров остаются сайту.
	let powerOn = false;
	const power = powerStore();
	const readOn = (value: unknown) =>
		(value as { on?: unknown } | undefined)?.on === true;
	void power.load().then((value) => {
		powerOn = readOn(value);
	});
	power.onChange((value) => {
		powerOn = readOn(value);
	});
	// Фокус не в главном кадре (верхняя страница, другой iframe) — клавиша уходит главному через фон.
	listenKeys((key) => {
		if (!shouldRelay({ here: hello.frameId, main: mainFrameId, powerOn, key }))
			return false;
		void send({ op: "key", key });
		return true;
	});

	window.__wordsExWeb = { rescan: scan };
	browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
		const m = msg as WebMessage | undefined;
		if (m?.channel !== WEB) return;
		// Фон проверяет, жив ли кадр, прежде чем выбрать главный.
		if (m.op === "ping") {
			sendResponse(true);
			return;
		}
		// Без `await` до `handle`: в `install` скачивание начинается сразу, пока жест жив.
		if (m.op === "pack" && host) {
			void host.handle(m).then(sendResponse);
			return true;
		}
		// Панель «Серия» (Л5): выбор дорожки, свой файл, сдвиг — у источника главного кадра.
		if (m.op === "panel") {
			if (!session) {
				sendResponse({ ok: false, error: "no-session" });
				return;
			}
			void session.panel(m.body).then(sendResponse);
			return true;
		}
		if (m.op === "main-frame") setMainFrame(m.frameId);
		else if (m.op === "key") session?.press(m.key);
		else if (m.op === "pack-progress") session?.packProgress(m.loaded);
	});

	// Кадр уходит (сайт убрал iframe, перешёл на другой адрес) — его видео больше не главное.
	window.addEventListener("pagehide", () => {
		void send({ op: "video", video: null });
	});

	// Верхняя страница зовёт скрипт во все кадры; новый `<iframe>` — повод сделать это снова.
	if (window === window.top) void send({ op: "inject" });
	// `load` у `<iframe>` не всплывает, но ловится в capture.
	document.addEventListener(
		"load",
		(event) => {
			if (event.target instanceof HTMLIFrameElement)
				void send({ op: "inject" });
		},
		true,
	);
	for (const type of ["loadedmetadata", "durationchange", "emptied"])
		document.addEventListener(type, rescanSoon, true);
	new MutationObserver((mutations) => {
		const added = mutations.some((m) =>
			[...m.addedNodes].some(
				(n) =>
					n instanceof Element &&
					(n.tagName === "VIDEO" || !!n.querySelector("video")),
			),
		);
		if (added) rescanSoon();
	}).observe(document.documentElement, { childList: true, subtree: true });
	setInterval(scan, POLL_MS);
	scan();
}
