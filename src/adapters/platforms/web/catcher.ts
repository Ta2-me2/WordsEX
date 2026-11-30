import type { Cue } from "../../../core/cues";
import { isSubtitleUrl } from "./detect";
import { readTextTrack } from "./dom";
import { REPLAY_EVENT, SUBTITLE_EVENT } from "./hook";

// Ловец дорожек кадра (этап Л3, DECISIONS п. 204, 206): файлы субтитров из списка загрузок кадра
// (буфер Resource Timing и `PerformanceObserver`), `<track>` и `textTracks` главного видео. Следить
// за сетью заранее не нужно: скрипт стоит только на включённых сайтах и спрашивает кадр сам.

/** Пойманная дорожка: адрес, что о ней знает плеер, и запасной способ прочитать. */
export interface Caught {
	/** `url:<адрес>` или `tt:<номер>`: по нему источник не качает одно и то же дважды. */
	id: string;
	/** Пусто у дорожки, у которой нет своего файла (`textTracks`). */
	url: string;
	/** Подпись `<track>`: язык у embf и Alloha — только в ней. */
	label: string;
	srclang: string;
	/** Когда кадр впервые увидел дорожку, мс. */
	seenAt: number;
	/** Прочитать реплики через `textTracks` (`hidden`); нет — читать нечем. */
	read?: () => Promise<Cue[]>;
	/**
	 * Текст файла, пойманный в ответе плеера (`web/hook.ts`, п. 247): качать не нужно, а часто и
	 * нельзя — одноразовый адрес, прокси.
	 */
	text?: string;
}

export interface Catcher {
	/** Дорожки сейчас: пойманные адреса, `<track>` и `textTracks` главного видео. */
	list(video: HTMLVideoElement | null): Caught[];
	/** Появился новый адрес, `<track>` или `textTrack`. */
	onChange(cb: () => void): void;
	/** Следить за `<track>` и `textTracks` этого видео (повторно — ничего). */
	watchVideo(video: HTMLVideoElement): void;
}

const READABLE = new Set(["subtitles", "captions"]);

export function createCatcher(now: () => number = Date.now): Catcher {
	const urls = new Map<string, number>();
	const firstSeen = new Map<string, number>();
	const trackSeen = new WeakMap<TextTrack, number>();
	const watched = new WeakSet<HTMLVideoElement>();
	const cbs: (() => void)[] = [];
	const notify = () => {
		for (const cb of cbs) cb();
	};

	// Файлы родных `<track>` приходят с `initiatorType: track`, а не `xmlhttprequest` (п. 206).
	const note = (entry: PerformanceResourceTiming) => {
		const url = entry.name;
		if (urls.has(url)) return;
		if (!isSubtitleUrl(url) && entry.initiatorType !== "track") return;
		urls.set(url, now());
		notify();
	};
	// Ответы плеера с субтитрами — из MAIN-мира кадра. Пойманное до запуска скрипта сайта
	// перехватчик повторяет по просьбе.
	const texts = new Map<string, { text: string; seenAt: number }>();
	document.addEventListener(SUBTITLE_EVENT, (event) => {
		try {
			const { url, text } = JSON.parse(String((event as CustomEvent).detail));
			if (typeof url !== "string" || typeof text !== "string") return;
			if (texts.get(url)?.text === text) return;
			texts.set(url, { text, seenAt: now() });
			notify();
		} catch {}
	});
	document.dispatchEvent(new CustomEvent(REPLAY_EVENT));
	for (const entry of performance.getEntriesByType("resource"))
		note(entry as PerformanceResourceTiming);
	new PerformanceObserver((list) => {
		for (const entry of list.getEntries())
			note(entry as PerformanceResourceTiming);
	}).observe({ type: "resource" });

	return {
		list(video) {
			const items: Caught[] = [];
			const els = video ? [...video.querySelectorAll("track")] : [];
			const byUrl = new Map(
				els.filter((el) => el.src).map((el) => [el.src, el]),
			);
			const trackInfo = (el: HTMLTrackElement | undefined) => ({
				label: el?.label ?? "",
				srclang: el?.srclang ?? "",
				...(el?.track && { read: () => readTextTrack(el.track) }),
			});
			for (const [url, seenAt] of urls)
				items.push({
					id: `url:${url}`,
					url,
					seenAt,
					...trackInfo(byUrl.get(url)),
				});
			// Отдельный id: адрес из списка загрузок мог не скачаться, а текст есть.
			for (const [url, { text, seenAt }] of texts)
				items.push({
					id: `text:${url}`,
					url,
					seenAt,
					...trackInfo(byUrl.get(url)),
					text,
				});
			// `<track>` отключённой дорожки браузер не качает: файл возьмём сами.
			for (const el of els) {
				if (!el.src || urls.has(el.src)) continue;
				if (!firstSeen.has(el.src)) firstSeen.set(el.src, now());
				items.push({
					id: `url:${el.src}`,
					url: el.src,
					seenAt: firstSeen.get(el.src) ?? now(),
					...trackInfo(el),
				});
			}
			// Дорожки без своего `<track src>`: плеер добавил их из кода.
			const own = new Set(els.map((el) => el.track));
			Array.from(video?.textTracks ?? []).forEach((track, index) => {
				if (own.has(track) || !READABLE.has(track.kind)) return;
				if (!trackSeen.has(track)) trackSeen.set(track, now());
				items.push({
					id: `tt:${index}`,
					url: "",
					label: track.label,
					srclang: track.language,
					seenAt: trackSeen.get(track) ?? now(),
					read: () => readTextTrack(track),
				});
			});
			return items;
		},
		onChange: (cb) => void cbs.push(cb),
		watchVideo(video) {
			if (watched.has(video)) return;
			watched.add(video);
			video.textTracks.addEventListener("addtrack", notify);
			new MutationObserver(notify).observe(video, { childList: true });
		},
	};
}
