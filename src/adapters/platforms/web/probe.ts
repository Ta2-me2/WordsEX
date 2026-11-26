// Dev-проба «любых сайтов» (этап Л1): типы сообщений и чистые функции без DOM и `#imports`,
// чтобы их проверяли модульные тесты. Кадр, фон и панель импортируют отсюда.

import { type SubFormat, sniffFormat } from "../../../core/formats/sniff";
import {
	chooseMainFrame,
	isSubtitleUrl,
	pathAndQuery,
	pickMainVideo,
	type VideoInfo,
} from "./detect";

export const WEB_PROBE = "words-ex:web-probe";
export const PROBE_SCRIPT = "/content-scripts/web-probe.js";
export const probeKey = (tabId: number) => `words-ex:web-probe:${tabId}`;

// Формат по содержимому живёт в ядре (этап Л2); проба берёт его оттуда.
// Главное видео, кадр и адреса субтитров переехали в `detect.ts` (этап Л3); проба берёт их оттуда.
export {
	chooseMainFrame,
	isSubtitleUrl,
	pickMainVideo,
	type SubFormat,
	sniffFormat,
	type VideoInfo,
};

export interface PlaylistInfo {
	/** HLS `EXT-X-MEDIA TYPE=SUBTITLES` / DASH `AdaptationSet` с текстом. */
	subtitles: { name: string; language: string; uri: string }[];
	/** HLS `EXT-X-MEDIA TYPE=AUDIO` / DASH `AdaptationSet` со звуком. */
	audio: { name: string; language: string }[];
	/** Строки-адреса без «#»: у медиаплейлиста это куски. */
	segments: number;
	/** Самое частое расширение этих адресов: `vtt`, `ts`, `m4s`, `""`. */
	segmentExt: string;
}

export interface FetchResult {
	ok: boolean;
	status: number;
	contentType: string;
	bytes: number;
	/** Первые 300 байт без BOM, `\r\n` → `\n`. */
	head: string;
	format: SubFormat;
	ms: number;
	error?: string;
	/** Только при `format` `m3u8` или `mpd`. */
	playlist?: PlaylistInfo;
}

export type HitSource = "buffer" | "observer";

export interface SubtitleHit {
	url: string;
	initiator: string;
	source: HitSource;
	at: number;
	skipped?: true;
	bg?: FetchResult;
	frame?: FetchResult;
}

export interface PlaylistHit {
	url: string;
	source: HitSource;
	at: number;
	bg?: FetchResult;
}

export interface OtherHit {
	url: string;
	initiator: string;
	/** `encodedBodySize`. */
	bytes: number;
	source: HitSource;
	at: number;
}

export interface TrackInfo {
	kind: string;
	label: string;
	language: string;
	mode: string;
	cues: number | null;
	firstCue: string;
}

export interface TrackElInfo {
	src: string;
	srclang: string;
	label: string;
	kind: string;
}

export interface KeyHit {
	key: "ArrowLeft" | "ArrowRight";
	from: "frame" | "relay";
	ms: number;
}

export interface SeekHit {
	key: KeyHit["key"];
	from: number;
	target: number;
	landed: number;
	ms: number;
	ok: boolean;
}

export interface CaptionItem {
	path: string;
	text: string;
}

export interface CaptionSample {
	/** `currentTime`, с. */
	at: number;
	items: CaptionItem[];
}

export interface FrameReport {
	url: string;
	top: boolean;
	videos: VideoInfo[];
	/** Индекс главного видео или -1. */
	main: number;
	resources: { total: number; bufferFull: boolean };
	subtitles: SubtitleHit[];
	playlists: PlaylistHit[];
	/** Последние 40. */
	others: OtherHit[];
	tracks: TrackInfo[];
	trackEls: TrackElInfo[];
	plate: boolean;
	/** `div#rootVideoEl.video-js`. */
	container: string;
	containerPositioned: boolean;
	captions: CaptionSample[];
	canvasOverVideo: boolean;
	shadowHosts: number;
	/** По 10 последних. */
	keys: KeyHit[];
	seeks: SeekHit[];
}

export interface ProbeFrame extends FrameReport {
	frameId: number;
	via: "click" | "iframe";
	reportedAt: number;
}

export interface ProbeTab {
	injectedAt: number;
	injectMs: number;
	injectedFrames: number;
	injectError?: string;
	lastVia: "click" | "iframe";
	mainFrameId: number | null;
	frames: Record<string, ProbeFrame>;
	/** «Скачать» у прочих загрузок, по URL. */
	extra: Record<string, FetchResult>;
}

export type ProbeMessage = {
	channel: typeof WEB_PROBE;
} & ( // панель → фон; ответ { ok, frames, ms, error? }
	| { op: "inject"; tabId: number }
	// панель → фон; результат ложится в ProbeTab.extra
	| { op: "fetch-other"; tabId: number; url: string }
	// кадр → фон; ответ { frameId }
	| { op: "report"; report: FrameReport }
	// кадр → фон; ответ FetchResult
	| { op: "fetch"; url: string }
	// кадр → фон
	| { op: "reinject" }
	// кадр → фон → главный кадр
	| { op: "key"; key: KeyHit["key"]; sentAt: number }
	// фон → все кадры
	| { op: "main-frame"; frameId: number | null }
);

// ───────────────────────── адреса ─────────────────────────

export function isPlaylistUrl(url: string): boolean {
	const parts = pathAndQuery(url);
	return !!parts && /\.(m3u8|mpd)$/.test(parts.path);
}

const NOISE_EXT =
	/\.(ts|m4s|mp4|m4a|m4v|aac|webm|jpg|jpeg|png|webp|gif|svg|ico|js|css|woff|woff2)$/;

export function isMediaNoise(url: string): boolean {
	const parts = pathAndQuery(url);
	return !!parts && NOISE_EXT.test(parts.path);
}

// ───────────────────────── плейлисты ─────────────────────────

function attrs(line: string): Record<string, string> {
	const out: Record<string, string> = {};
	const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
	for (let m = re.exec(line); m; m = re.exec(line))
		out[m[1] ?? ""] = m[3] ?? m[2] ?? "";
	return out;
}

function xmlAttrs(source: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const m of source.matchAll(/([A-Za-z:_-]+)="([^"]*)"/g))
		out[m[1] ?? ""] = m[2] ?? "";
	return out;
}

function commonExt(addresses: string[]): string {
	const count = new Map<string, number>();
	for (const address of addresses) {
		let path = address;
		try {
			path = new URL(address, "https://x.invalid/").pathname;
		} catch {
			// относительный адрес без разбора — берём как есть
		}
		const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
		count.set(ext, (count.get(ext) ?? 0) + 1);
	}
	let best = "";
	let bestCount = 0;
	for (const [ext, n] of count)
		if (n > bestCount) {
			best = ext;
			bestCount = n;
		}
	return best;
}

function dashInfo(text: string): PlaylistInfo {
	const info: PlaylistInfo = {
		subtitles: [],
		audio: [],
		segments: 0,
		segmentExt: "",
	};
	for (const match of text.matchAll(
		/<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/g,
	)) {
		const set = xmlAttrs(match[1] ?? "");
		const inner = /<Representation\b([^>]*)/.exec(match[2] ?? "");
		const rep = inner ? xmlAttrs(inner[1] ?? "") : {};
		const mime = set.mimeType ?? rep.mimeType ?? "";
		const kind = set.contentType ?? "";
		if (
			kind === "text" ||
			mime === "text/vtt" ||
			mime === "application/ttml+xml"
		)
			info.subtitles.push({
				name: set.label ?? "",
				language: set.lang ?? "",
				uri: "",
			});
		else if (kind === "audio" || mime.startsWith("audio/"))
			info.audio.push({ name: set.label ?? "", language: set.lang ?? "" });
	}
	return info;
}

/** Что в плейлисте: дорожки субтитров и звука, куски. */
export function playlistInfo(text: string): PlaylistInfo {
	if (/<MPD[\s>]/.test(text)) return dashInfo(text);
	const info: PlaylistInfo = {
		subtitles: [],
		audio: [],
		segments: 0,
		segmentExt: "",
	};
	const addresses: string[] = [];
	for (const raw of text.replace(/^﻿/, "").split(/\r?\n/)) {
		const line = raw.trim();
		if (!line) continue;
		if (line.startsWith("#EXT-X-MEDIA:")) {
			const a = attrs(line.slice("#EXT-X-MEDIA:".length));
			if (a.TYPE === "SUBTITLES")
				info.subtitles.push({
					name: a.NAME ?? "",
					language: a.LANGUAGE ?? "",
					uri: a.URI ?? "",
				});
			else if (a.TYPE === "AUDIO")
				info.audio.push({ name: a.NAME ?? "", language: a.LANGUAGE ?? "" });
		} else if (!line.startsWith("#")) addresses.push(line);
	}
	info.segments = addresses.length;
	info.segmentExt = commonExt(addresses);
	return info;
}

// ───────────────────────── видео и кадры ─────────────────────────

export function isSameCaption(a: CaptionItem[], b: CaptionItem[]): boolean {
	return (
		a.length === b.length && a.every((item, i) => item.text === b[i]?.text)
	);
}

// ───────────────────────── скачивание ─────────────────────────

const HEAD_BYTES = 300;

/** Скачивает через `run`, не бросает: сбой — `status: 0` и `error`. */
export async function fetchProbe(
	run: () => Promise<Response>,
	now: () => number = () => performance.now(),
): Promise<FetchResult> {
	const started = now();
	try {
		const res = await run();
		const buffer = await res.arrayBuffer();
		const contentType = res.headers.get("content-type") ?? "";
		const text = new TextDecoder().decode(buffer);
		const format = sniffFormat(text, contentType);
		const head = new TextDecoder()
			.decode(buffer.slice(0, HEAD_BYTES))
			.replace(/^﻿/, "")
			.replace(/\r\n/g, "\n");
		const result: FetchResult = {
			ok: res.ok,
			status: res.status,
			contentType,
			bytes: buffer.byteLength,
			head,
			format,
			ms: Math.round(now() - started),
		};
		if (format === "m3u8" || format === "mpd")
			result.playlist = playlistInfo(text);
		return result;
	} catch (error) {
		return {
			ok: false,
			status: 0,
			contentType: "",
			bytes: 0,
			head: "",
			format: "unknown",
			ms: Math.round(now() - started),
			error: String(error),
		};
	}
}
