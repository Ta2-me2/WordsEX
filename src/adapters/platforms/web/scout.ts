import { browser } from "#imports";
import {
	isNewVideo,
	isPlayerCandidate,
	isSubtitleUrl,
	SCOUT,
	type VideoIdentity,
} from "./detect";
import { videoInfo } from "./dom";
import { WEB } from "./messages";

// Разведчик (Л8, DECISIONS п. 248): стоит на всех сайтах во всех кадрах и только ищет видео, похожее
// на плеер. Ничего не рисует, не качает, не хранит, не слушает клавиши; наружу — одно сообщение
// фону «плеер найден». Файл маленький (≤ 12 КБ): он загружается в каждую страницу.

declare global {
	interface Window {
		__wordsExScout?: true;
	}
}

const EVENTS = ["loadedmetadata", "durationchange", "playing", "resize"];
const TRACK_KINDS = new Set(["subtitles", "captions"]);

function hasSubtitles(video: HTMLVideoElement): boolean {
	return (
		Array.from(video.textTracks).some((track) => TRACK_KINDS.has(track.kind)) ||
		performance
			.getEntriesByType("resource")
			.some((entry) => isSubtitleUrl(entry.name))
	);
}

export function startScout(limits = SCOUT) {
	if (window.__wordsExScout) return;
	window.__wordsExScout = true;
	const ids = new WeakMap<HTMLVideoElement, number>();
	let nextId = 1;
	let last: VideoIdentity | null = null;

	function check(video: HTMLVideoElement) {
		const info = videoInfo(video);
		// Список загрузок смотрим, только когда всё остальное подошло.
		if (!isPlayerCandidate(info, true, limits)) return;
		if (!isPlayerCandidate(info, hasSubtitles(video), limits)) return;
		const el = ids.get(video) ?? nextId++;
		ids.set(video, el);
		const next = { el, src: info.src, durationSec: info.durationSec };
		if (!isNewVideo(last, next)) return;
		last = next;
		try {
			browser.runtime
				.sendMessage({ channel: WEB, op: "found" })
				.catch(() => undefined);
		} catch {
			// Расширение обновили: этот экземпляр осиротел.
		}
	}

	const checkAll = () => {
		for (const video of document.querySelectorAll("video")) check(video);
	};
	checkAll();
	for (const type of EVENTS)
		document.addEventListener(
			type,
			(event) => {
				if (event.target instanceof HTMLVideoElement) check(event.target);
			},
			true,
		);
	// Новый или скрытый iframe бывает 0×0, когда видео уже загружено; событий у видео больше не будет.
	window.addEventListener("resize", checkAll);
}
