// Общие чистые функции «любых сайтов» (этапы Л1 и Л3): главное видео, главный кадр, реклама,
// адреса субтитров. Без DOM и `#imports`: их проверяют модульные тесты, кадр и фон импортируют отсюда.

export interface VideoInfo {
	width: number;
	height: number;
	/** `NaN` → `null`. */
	durationSec: number | null;
	/** `duration === Infinity`. */
	live: boolean;
	/** `currentSrc`, не больше 200 символов. */
	src: string;
	paused: boolean;
	visible: boolean;
}

import type { Key } from "../../../core/keys";

// ───────────────────────── адреса ─────────────────────────

export function pathAndQuery(
	url: string,
): { path: string; query: URLSearchParams } | null {
	try {
		const u = new URL(url);
		return { path: u.pathname.toLowerCase(), query: u.searchParams };
	} catch {
		return null;
	}
}

const SUB_EXT = /\.(vtt|webvtt|srt|ass|ssa|ttml|dfxp)$/;
const SUB_QUERY = /^(vtt|webvtt|srt|ass|ssa|ttml|dfxp)$/i;

/**
 * Известные сервисы субтитров без расширения в адресе (DECISIONS п. 226). Wyzie Subs: плеер
 * vidfast.vc (myflixerz) берёт список дорожек `/wyzie?id=…` и файл `/wyzie/<токен>` — файл и нужен.
 */
const SUB_PATHS = [/\/wyzie\/[^/]+$/];

export function isSubtitleUrl(url: string): boolean {
	const parts = pathAndQuery(url);
	if (!parts) return false;
	if (SUB_EXT.test(parts.path)) return true;
	if (SUB_PATHS.some((re) => re.test(parts.path))) return true;
	return ["format", "fmt", "type", "ext"].some((key) =>
		SUB_QUERY.test(parts.query.get(key) ?? ""),
	);
}

/** Сайт, где работает расширение само: YouTube и Netflix (и их поддомены). */
const OWN_SITES = ["youtube.com", "netflix.com"];

/** Хост подходит «любым сайтам»: непустой и не YouTube с Netflix. */
export function isWebHost(host: string): boolean {
	const h = host.trim().toLowerCase();
	if (!h) return false;
	return !OWN_SITES.some((own) => h === own || h.endsWith(`.${own}`));
}

/** Шаблон адресов сайта для регистрации скрипта. */
export const siteMatch = (host: string) => `*://${host}/*`;

// ───────────────────────── разведчик (Л8) ─────────────────────────

/**
 * Пороги разведчика (DECISIONS п. 248). `maxSec` — спайк 29.11.2026: Twitch на миг отдаёт прямому
 * эфиру длину 9,2·10¹² с, CNN до ролика — 360 000 с.
 */
export const SCOUT = {
	minWidth: 320,
	minHeight: 180,
	longSec: 600,
	shortSec: 60,
	maxSec: 12 * 3600,
};

/** Видео похоже на плеер с фильмом: видимое, крупное, длинное — или короче, но с субтитрами. */
export function isPlayerCandidate(
	v: VideoInfo,
	hasSubtitles: boolean,
	limits = SCOUT,
): boolean {
	if (!v.visible || v.live || v.durationSec === null) return false;
	if (v.width < limits.minWidth || v.height < limits.minHeight) return false;
	if (v.durationSec > limits.maxSec) return false;
	return v.durationSec >= (hasSubtitles ? limits.shortSec : limits.longSec);
}

const plainHost = (host: string) =>
	host.trim().toLowerCase().replace(/\.$/, "");

/** Хост из списка исключений или его поддомен. */
export function isExcluded(host: string, excluded: readonly string[]): boolean {
	const h = plainHost(host);
	return excluded.some((entry) => {
		const own = plainHost(entry);
		return !!own && (h === own || h.endsWith(`.${own}`));
	});
}

/** `on` — сайт включён; `offer` — разведчик нашёл плеер, ставим выключенную кнопку; `off` — молчим. */
export type SiteState = "on" | "offer" | "off";

export function siteState(o: {
	host: string;
	sites: string[];
	excluded: string[];
	auto: boolean;
	found: boolean;
}): SiteState {
	if (!isWebHost(o.host)) return "off";
	if (o.sites.includes(o.host)) return "on";
	if (!o.auto || isExcluded(o.host, o.excluded)) return "off";
	return o.found ? "offer" : "off";
}

// ───────────────────────── видео и кадры ─────────────────────────

const area = (v: { width: number; height: number }) => v.width * v.height;

/** Индекс главного видео: видимое, самое большое, с длительностью или прямой эфир. -1 — нет. */
export function pickMainVideo(videos: VideoInfo[]): number {
	let best = -1;
	let bestArea = 0;
	videos.forEach((video, index) => {
		const hasLength = (video.durationSec ?? 0) > 0 || video.live;
		if (!video.visible || !hasLength) return;
		if (best < 0 || area(video) > bestArea) {
			best = index;
			bestArea = area(video);
		}
	});
	return best;
}

/** Текущее главное остаётся им, пока его площадь не меньше этой доли лучшей (DECISIONS п. 211). */
const KEEP_MAIN_SHARE = 0.9;

/**
 * Главное видео с липкостью: `current` — индекс прежнего главного в новом списке (-1 — не было).
 * Оно остаётся, пока видимо, с длительностью и не сильно меньше лучшего: размер у плеера дрожит.
 */
export function pickMainStable(videos: VideoInfo[], current: number): number {
	const best = pickMainVideo(videos);
	const kept = videos[current];
	if (best < 0 || !kept || current === best) return best;
	const hasLength = (kept.durationSec ?? 0) > 0 || kept.live;
	const bestVideo = videos[best];
	if (
		kept.visible &&
		hasLength &&
		bestVideo &&
		area(kept) >= area(bestVideo) * KEEP_MAIN_SHARE
	)
		return current;
	return best;
}

/** `frameId` кадра с самым большим главным видео; нет такого — `null`. */
export function chooseMainFrame(
	frames: { frameId: number; main: number; videos: VideoInfo[] }[],
): number | null {
	let best: { frameId: number; size: number } | null = null;
	for (const frame of frames) {
		const video = frame.videos[frame.main];
		if (frame.main < 0 || !video) continue;
		const size = area(video);
		if (!best || size > best.size) best = { frameId: frame.frameId, size };
	}
	return best?.frameId ?? null;
}

/** Другое видео на странице: элемент, адрес и длина. */
export interface VideoIdentity {
	/** Номер элемента `<video>` (кадр нумерует их сам). */
	el: number;
	src: string;
	durationSec: number | null;
}

/** Длительность, на которую ложная смена `blob:` не тянет (DECISIONS п. 211). */
const SAME_DURATION_S = 0.5;

/**
 * Началось другое видео: другой элемент или другой адрес. MSE-плееры меняют `blob:` и у того же
 * видео, поэтому смена адреса при той же длине (±0,5 с) — не новое видео.
 */
export function isNewVideo(
	prev: VideoIdentity | null,
	next: VideoIdentity,
): boolean {
	if (!prev) return true;
	if (prev.el !== next.el) return true;
	if (prev.src === next.src) return false;
	if (prev.durationSec !== null && next.durationSec !== null)
		return Math.abs(prev.durationSec - next.durationSec) > SAME_DURATION_S;
	return true;
}

// ───────────────────────── реклама ─────────────────────────

export interface VideoBox {
	left: number;
	top: number;
	width: number;
	height: number;
	playing: boolean;
	visible: boolean;
}

/** Другое видео закрывает не меньше этой доли главного — это реклама (DECISIONS п. 212). */
const AD_OVERLAP = 0.5;

/**
 * Поверх главного видео играет другое (VAST/VPAID): видимое, не на паузе и закрывает половину
 * главного. Угловая заглушка 160×90 над 960×540 — не реклама.
 */
export function adOverMain(main: VideoBox, others: VideoBox[]): boolean {
	const mainArea = main.width * main.height;
	if (mainArea <= 0) return false;
	return others.some((other) => {
		if (!other.visible || !other.playing) return false;
		const w =
			Math.min(main.left + main.width, other.left + other.width) -
			Math.max(main.left, other.left);
		const h =
			Math.min(main.top + main.height, other.top + other.height) -
			Math.max(main.top, other.top);
		return w > 0 && h > 0 && (w * h) / mainArea >= AD_OVERLAP;
	});
}

// ───────────────────────── клавиши ─────────────────────────

/**
 * Передать клавишу главному кадру (Л4b, DECISIONS п. 221): главный кадр есть и он не этот. E — всегда
 * (временное включение главного кадра отсюда не видно), остальные — когда Words EX включён «навсегда».
 */
export function shouldRelay(s: {
	here: number;
	main: number | null;
	powerOn: boolean;
	key: Key;
}): boolean {
	return (
		s.main !== null && s.main !== s.here && (s.key === "KeyE" || s.powerOn)
	);
}
