import { browser } from "#imports";
import { listenKeys } from "../../../core/keys";
import { followFullscreen } from "../../../core/overlay/fullscreen";
import {
	type CaptionItem,
	type CaptionSample,
	type FetchResult,
	type FrameReport,
	fetchProbe,
	type HitSource,
	isMediaNoise,
	isPlaylistUrl,
	isSameCaption,
	isSubtitleUrl,
	type KeyHit,
	type OtherHit,
	type PlaylistHit,
	type ProbeMessage,
	pickMainVideo,
	type SeekHit,
	type SubtitleHit,
	type TrackElInfo,
	type TrackInfo,
	type VideoInfo,
	WEB_PROBE,
} from "./probe";

// Логика пробы в кадре (этап Л1). Скрипт вставляют во все кадры вкладки; в каждом кадре он
// собирает видео, файлы субтитров и дорожки. Главный кадр (с самым большим видео) ещё рисует
// плашку, ловит ← → и ищет, где плеер рисует реплику. Вне DOM-логики — `probe.ts`.

type Body = ProbeMessage extends infer M
	? M extends unknown
		? Omit<M, "channel">
		: never
	: never;

interface ProbeState {
	rescan(): void;
}

declare global {
	interface Window {
		__wordsExProbe?: ProbeState;
	}
}

const REPORT_MS = 150;
const RESCAN_MS = 300;
const CAPTION_MS = 1000;
const MAX_AUTO_FETCH = 20;
const MAX_OTHERS = 40;
const MAX_LOG = 10;
const MAX_CAPTIONS = 5;
const MAX_SCANNED = 2000;
const SEEK_STEP_S = 2;
const SEEK_WAIT_MS = 3000;
const TRACK_WAIT_MS = 2000;
const TRACK_POLL_MS = 100;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function send<T>(body: Body): Promise<T | undefined> {
	return browser.runtime
		.sendMessage({ channel: WEB_PROBE, ...body })
		.catch(() => undefined) as Promise<T | undefined>;
}

/** `tag#id.class1.class2` */
function describeEl(el: Element): string {
	const id = el.id ? `#${el.id}` : "";
	const classes = [...el.classList]
		.slice(0, 3)
		.map((c) => `.${c}`)
		.join("");
	return `${el.tagName.toLowerCase()}${id}${classes}`;
}

/** Контейнер плеера: самый верхний предок (кроме `body` и `html`), по размеру равный видео (±2 px). */
function playerBox(video: HTMLVideoElement): HTMLElement {
	const own = video.getBoundingClientRect();
	let best: HTMLElement | null = null;
	// `body` и `html` не берём: плеер в iframe занимает кадр целиком, и размер у них такой же.
	for (
		let el = video.parentElement;
		el && el !== document.body && el !== document.documentElement;
		el = el.parentElement
	) {
		const r = el.getBoundingClientRect();
		if (
			Math.abs(r.width - own.width) <= 2 &&
			Math.abs(r.height - own.height) <= 2
		)
			best = el;
		else break;
	}
	return best ?? video.parentElement ?? document.body;
}

function videoInfo(video: HTMLVideoElement): VideoInfo {
	const r = video.getBoundingClientRect();
	const duration = video.duration;
	return {
		width: Math.round(r.width),
		height: Math.round(r.height),
		durationSec: Number.isNaN(duration)
			? null
			: Number.isFinite(duration)
				? duration
				: null,
		live: duration === Number.POSITIVE_INFINITY,
		src: (video.currentSrc || video.src || "").slice(0, 200),
		paused: video.paused,
		visible:
			r.width > 0 &&
			r.height > 0 &&
			getComputedStyle(video).visibility !== "hidden",
	};
}

function overlapShare(a: DOMRect, b: DOMRect): number {
	const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
	const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
	if (w <= 0 || h <= 0) return 0;
	return (w * h) / (b.width * b.height);
}

export function startWebProbe() {
	const existing = window.__wordsExProbe;
	if (existing) {
		// Повторная вставка (клик по пробе, новый iframe): второй экземпляр не нужен.
		existing.rescan();
		return;
	}

	const top = window === window.top;
	let myFrameId: number | null = null;
	let mainFrameId: number | null = null;
	const seen = new Set<string>();
	const subtitles: SubtitleHit[] = [];
	const playlists: PlaylistHit[] = [];
	const others: OtherHit[] = [];
	const captions: CaptionSample[] = [];
	const keysLog: KeyHit[] = [];
	const seeks: SeekHit[] = [];
	let videoEls: HTMLVideoElement[] = [];
	let videos: VideoInfo[] = [];
	let main = -1;
	let tracks: TrackInfo[] = [];
	let trackEls: TrackElInfo[] = [];
	let resourcesTotal = 0;
	let canvasOverVideo = false;
	let shadowHosts = 0;
	let containerPositioned = false;
	let readingTracks = false;

	const mainVideo = () => (main >= 0 ? (videoEls[main] ?? null) : null);
	const isMainHere = () =>
		myFrameId !== null && myFrameId === mainFrameId && main >= 0;

	// ───────── отчёт ─────────

	let reportTimer: ReturnType<typeof setTimeout> | undefined;
	function scheduleReport() {
		clearTimeout(reportTimer);
		reportTimer = setTimeout(async () => {
			const video = mainVideo();
			const report: FrameReport = {
				url: location.href,
				top,
				videos,
				main,
				resources: { total: resourcesTotal, bufferFull: resourcesTotal >= 250 },
				subtitles,
				playlists,
				others,
				tracks,
				trackEls,
				plate: !!plate?.host.isConnected,
				container: video ? describeEl(playerBox(video)) : "",
				containerPositioned,
				captions,
				canvasOverVideo,
				shadowHosts,
				keys: keysLog,
				seeks,
			};
			const answer = await send<{
				frameId: number;
				mainFrameId: number | null;
			}>({ op: "report", report });
			if (!answer) return;
			myFrameId = answer.frameId;
			mainFrameId = answer.mainFrameId;
			applyMain();
		}, REPORT_MS);
	}

	// ───────── файлы субтитров ─────────

	async function fetchBoth(hit: SubtitleHit) {
		const [bg, frame] = await Promise.all([
			send<FetchResult>({ op: "fetch", url: hit.url }),
			fetchProbe(() => fetch(hit.url)),
		]);
		hit.bg = bg;
		hit.frame = frame;
		scheduleReport();
	}

	async function fetchPlaylist(hit: PlaylistHit) {
		hit.bg = await send<FetchResult>({ op: "fetch", url: hit.url });
		scheduleReport();
	}

	function noteResource(entry: PerformanceResourceTiming, source: HitSource) {
		const url = entry.name;
		if (seen.has(url)) return;
		seen.add(url);
		const at = Date.now();
		const initiator = entry.initiatorType;
		if (isSubtitleUrl(url)) {
			const hit: SubtitleHit = { url, initiator, source, at };
			subtitles.push(hit);
			// После 20-го файла — не качаем, только помечаем.
			if (subtitles.length > MAX_AUTO_FETCH) hit.skipped = true;
			else void fetchBoth(hit);
		} else if (isPlaylistUrl(url)) {
			const hit: PlaylistHit = { url, source, at };
			playlists.push(hit);
			void fetchPlaylist(hit);
		} else if (
			(initiator === "xmlhttprequest" || initiator === "fetch") &&
			!isMediaNoise(url)
		) {
			others.push({ url, initiator, bytes: entry.encodedBodySize, source, at });
			if (others.length > MAX_OTHERS) others.shift();
		}
		scheduleReport();
	}

	// ───────── видео, дорожки ─────────

	async function readTracks(video: HTMLVideoElement | null) {
		if (readingTracks) return;
		readingTracks = true;
		try {
			const out: TrackInfo[] = [];
			for (const track of Array.from(video?.textTracks ?? [])) {
				const was = track.mode;
				const readable =
					track.kind === "subtitles" || track.kind === "captions";
				if (readable && was === "disabled") track.mode = "hidden";
				for (
					let waited = 0;
					readable && !track.cues?.length && waited < TRACK_WAIT_MS;
					waited += TRACK_POLL_MS
				)
					await sleep(TRACK_POLL_MS);
				const first = track.cues?.[0] as VTTCue | undefined;
				out.push({
					kind: track.kind,
					label: track.label,
					language: track.language,
					mode: was,
					cues: track.cues ? track.cues.length : null,
					firstCue: first?.text ?? "",
				});
				if (readable && was === "disabled") track.mode = "disabled";
			}
			tracks = out;
		} finally {
			readingTracks = false;
		}
		scheduleReport();
	}

	function scan() {
		videoEls = [...document.querySelectorAll("video")];
		videos = videoEls.map(videoInfo);
		main = pickMainVideo(videos);
		const video = mainVideo();
		trackEls = video
			? [...video.querySelectorAll("track")].map((t) => ({
					src: t.src,
					srclang: t.srclang,
					label: t.label,
					kind: t.kind,
				}))
			: [];
		void readTracks(video);
		const entries = performance.getEntriesByType(
			"resource",
		) as PerformanceResourceTiming[];
		resourcesTotal = entries.length;
		for (const entry of entries) noteResource(entry, "buffer");
		applyMain();
		scheduleReport();
	}

	// ───────── плашка ─────────

	interface Plate {
		host: HTMLElement;
		box: HTMLElement;
		container: HTMLElement;
	}
	let plate: Plate | null = null;
	let plateActive = false;
	let lastKeyLine = "";
	let fullscreenFollowed = false;

	function updatePlate() {
		if (!plate) return;
		plate.box.textContent = `Words EX probe · ${location.host}${lastKeyLine ? `\n${lastKeyLine}` : ""}`;
	}

	function showPlate(video: HTMLVideoElement) {
		const container = playerBox(video);
		plateActive = true;
		if (plate?.container === container && plate.host.isConnected) {
			updatePlate();
			return;
		}
		if (!plate) {
			const host = document.createElement("div");
			host.id = "words-ex-probe";
			host.style.cssText =
				"position:absolute;left:50%;bottom:12%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;background:rgba(0,0,0,.75);color:#fff;font:20px system-ui;padding:6px 12px;border-radius:6px;white-space:pre;text-align:center";
			const box = document.createElement("div");
			host.attachShadow({ mode: "open" }).append(box);
			plate = { host, box, container };
		}
		plate.container = container;
		if (getComputedStyle(container).position === "static") {
			container.style.position = "relative";
			containerPositioned = true;
		}
		container.append(plate.host);
		if (!fullscreenFollowed) {
			fullscreenFollowed = true;
			followFullscreen(plate.host, () => plate?.container ?? container);
			// Слушатель `followFullscreen` стоит раньше: после него убираем плашку, если кадр уже не главный.
			document.addEventListener("fullscreenchange", () => {
				if (!plateActive) plate?.host.remove();
			});
		}
		updatePlate();
	}

	function hidePlate() {
		plateActive = false;
		plate?.host.remove();
	}

	// ───────── реплики плеера ─────────

	function pathOf(el: Element, container: Element): string {
		const parts = [describeEl(el)];
		let up = el.parentElement;
		for (let i = 0; i < 4 && up && up !== container; i++, up = up.parentElement)
			parts.push(describeEl(up));
		return parts.reverse().join(" > ");
	}

	function snapshotCaptions() {
		const video = mainVideo();
		if (!video || !plate) return;
		const container = plate.container;
		const area = video.getBoundingClientRect();
		const items: CaptionItem[] = [];
		const all = container.querySelectorAll("*");
		let shadows = 0;
		let canvas = false;
		for (let i = 0; i < all.length && i < MAX_SCANNED; i++) {
			const el = all[i];
			if (!el) continue;
			if (el === plate.host) continue;
			if (el.shadowRoot) shadows++;
			if (
				el instanceof HTMLCanvasElement &&
				overlapShare(el.getBoundingClientRect(), area) >= 0.5
			)
				canvas = true;
			if (items.length >= MAX_CAPTIONS) continue;
			if (el.closest("video,button,[role=button],input,select,svg")) continue;
			const own = [...el.childNodes]
				.filter((n) => n.nodeType === Node.TEXT_NODE)
				.map((n) => n.textContent ?? "")
				.join(" ")
				.replace(/\s+/g, " ")
				.trim();
			if (own.length < 2 || own.length > 200) continue;
			if (/^\d{1,2}:\d{2}(:\d{2})?/.test(own)) continue;
			const r = el.getBoundingClientRect();
			if (r.width <= 0 || r.height <= 0) continue;
			const cx = r.left + r.width / 2;
			const cy = r.top + r.height / 2;
			if (
				cx < area.left ||
				cx > area.right ||
				cy < area.top ||
				cy > area.bottom
			)
				continue;
			if (r.top < area.top + area.height / 2) continue;
			items.push({ path: pathOf(el, container), text: own });
		}
		canvasOverVideo = canvas;
		shadowHosts = shadows;
		const last = captions.at(-1);
		if (items.length && !(last && isSameCaption(last.items, items))) {
			captions.push({ at: Math.round(video.currentTime * 10) / 10, items });
			if (captions.length > MAX_CAPTIONS) captions.shift();
		}
		scheduleReport();
	}

	let captionTimer: ReturnType<typeof setInterval> | undefined;

	function applyMain() {
		const video = mainVideo();
		if (isMainHere() && video) {
			showPlate(video);
			if (!captionTimer)
				captionTimer = setInterval(snapshotCaptions, CAPTION_MS);
		} else {
			hidePlate();
			clearInterval(captionTimer);
			captionTimer = undefined;
		}
	}

	// ───────── клавиши ─────────

	async function seekBy(
		key: KeyHit["key"],
		video: HTMLVideoElement,
	): Promise<SeekHit> {
		const from = video.currentTime;
		const limit = Number.isFinite(video.duration)
			? video.duration
			: Number.POSITIVE_INFINITY;
		const target = Math.min(
			Math.max(from + (key === "ArrowRight" ? SEEK_STEP_S : -SEEK_STEP_S), 0),
			limit,
		);
		const started = performance.now();
		await new Promise<void>((resolve) => {
			const done = () => {
				video.removeEventListener("seeked", done);
				resolve();
			};
			video.addEventListener("seeked", done);
			setTimeout(done, SEEK_WAIT_MS);
			video.currentTime = target;
		});
		const landed = video.currentTime;
		return {
			key,
			from,
			target,
			landed,
			ms: Math.round(performance.now() - started),
			ok: Math.abs(landed - target) < 0.5,
		};
	}

	async function handleKey(
		key: KeyHit["key"],
		from: KeyHit["from"],
		ms: number,
	) {
		keysLog.push({ key, from, ms });
		if (keysLog.length > MAX_LOG) keysLog.shift();
		const arrow = key === "ArrowRight" ? "→" : "←";
		lastKeyLine = `${arrow} ${from}${from === "relay" ? ` · ${ms} мс` : ""}`;
		plate?.host.setAttribute("data-last-key", `${key}:${from}`);
		updatePlate();
		scheduleReport();
		const video = mainVideo();
		if (!video) return;
		const hit = await seekBy(key, video);
		seeks.push(hit);
		if (seeks.length > MAX_LOG) seeks.shift();
		lastKeyLine += ` · ${hit.from.toFixed(1)} → ${hit.landed.toFixed(1)} ${hit.ok ? "✓" : "✗"}`;
		updatePlate();
		scheduleReport();
	}

	listenKeys((key) => {
		if (key !== "ArrowLeft" && key !== "ArrowRight") return false;
		if (isMainHere()) {
			void handleKey(key, "frame", 0);
			return true;
		}
		if (mainFrameId !== null) {
			void send({ op: "key", key, sentAt: Date.now() });
			return true;
		}
		return false;
	});

	browser.runtime.onMessage.addListener((msg) => {
		const m = msg as ProbeMessage | undefined;
		if (m?.channel !== WEB_PROBE) return;
		if (m.op === "main-frame") {
			mainFrameId = m.frameId;
			applyMain();
		} else if (m.op === "key") {
			void handleKey(m.key, "relay", Date.now() - m.sentAt);
		}
	});

	// ───────── слушатели ─────────

	let rescanTimer: ReturnType<typeof setTimeout> | undefined;
	const rescanSoon = () => {
		clearTimeout(rescanTimer);
		rescanTimer = setTimeout(scan, RESCAN_MS);
	};

	new PerformanceObserver((list) => {
		for (const entry of list.getEntries())
			noteResource(entry as PerformanceResourceTiming, "observer");
	}).observe({ type: "resource" });

	document.addEventListener("loadedmetadata", rescanSoon, true);
	document.addEventListener("durationchange", rescanSoon, true);
	// `load` не всплывает, но ловится в capture: новый iframe — повод вставить скрипт и в него.
	document.addEventListener(
		"load",
		(event) => {
			if (event.target instanceof HTMLIFrameElement)
				void send({ op: "reinject" });
		},
		true,
	);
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

	window.__wordsExProbe = { rescan: scan };
	scan();
}
