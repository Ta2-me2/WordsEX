import type { Cue } from "../../../core/cues";
import { finalizeCues, type RawCue } from "../../../core/formats/text";
import type { VideoBox, VideoInfo } from "./detect";

// DOM-помощники «любых сайтов» (этапы Л1 и Л3): видео, контейнер плеера, чтение `textTracks`.
// Без `#imports`, чтобы пробный и боевой кадры импортировали их одинаково.

const TRACK_WAIT_MS = 2000;
const TRACK_POLL_MS = 100;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** `tag#id.class1.class2` */
export function describeEl(el: Element): string {
	const id = el.id ? `#${el.id}` : "";
	const classes = [...el.classList]
		.slice(0, 3)
		.map((c) => `.${c}`)
		.join("");
	return `${el.tagName.toLowerCase()}${id}${classes}`;
}

/** Контейнер плеера: самый верхний предок (кроме `body` и `html`), по размеру равный видео (±2 px). */
export function playerBox(video: HTMLVideoElement): HTMLElement {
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

export function videoInfo(video: HTMLVideoElement): VideoInfo {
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

/** Доля площади `b`, которую закрывает `a`. */
export function overlapShare(a: DOMRect, b: DOMRect): number {
	const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
	const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
	if (w <= 0 || h <= 0) return 0;
	return (w * h) / (b.width * b.height);
}

/** Прямоугольник видео на экране для поиска рекламы поверх главного (DECISIONS п. 212). */
export function videoBox(video: HTMLVideoElement): VideoBox {
	const r = video.getBoundingClientRect();
	return {
		left: r.left,
		top: r.top,
		width: r.width,
		height: r.height,
		playing: !video.paused,
		visible:
			r.width > 0 &&
			r.height > 0 &&
			getComputedStyle(video).visibility !== "hidden",
	};
}

/**
 * Реплики дорожки плеера. Отключённая дорожка не читается: на время переводим её в `hidden`, ждём
 * реплики до 2 с и возвращаем режим (так же читала проба Л1; чтение запускает загрузку файла).
 */
export async function readTextTrack(track: TextTrack): Promise<Cue[]> {
	const was = track.mode;
	if (was === "disabled") track.mode = "hidden";
	try {
		for (
			let waited = 0;
			!track.cues?.length && waited < TRACK_WAIT_MS;
			waited += TRACK_POLL_MS
		)
			await sleep(TRACK_POLL_MS);
		const raw: RawCue[] = Array.from(track.cues ?? []).map((cue) => ({
			startMs: cue.startTime * 1000,
			endMs: cue.endTime * 1000,
			lines: ((cue as VTTCue).text ?? "")
				.split("\n")
				.map((text) => ({ text, speaker: null })),
		}));
		return finalizeCues(raw);
	} finally {
		if (was === "disabled") track.mode = "disabled";
	}
}
