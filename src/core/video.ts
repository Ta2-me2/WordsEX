import type { AsrWord } from "./asr";
import type { Cue } from "./cues";

export type Platform = "youtube" | "netflix" | "web";
/** `file` — свой файл пользователя на «любом сайте» (Л5, F15). */
export type TrackKind = "human" | "asr" | "cc" | "file";

/** Что за видео открыто (SPEC §5, `videos`). Серия Netflix: `show`, `season?`, `episode`, `title` — название серии. */
export interface VideoMeta {
	platform: Platform;
	videoId: string;
	title: string;
	show?: string;
	season?: number;
	episode?: number;
	channel?: string;
	durationMs: number;
	/** Только у `web` (F15): хост верхней страницы. */
	site?: string;
	/** Только у `web`: адрес верхней страницы, откуда открыли видео. */
	pageUrl?: string;
	/** Только у `web`: названия поправлены в панели «Серия» (Л6) — `openVideo` их не меняет. */
	edited?: true;
	/** Только у `web`: сдвиг субтитров (Л5) при последнем показе, мс; `> 0` — субтитры позже видео. */
	offsetMs?: number;
}

/** Название серии или фильма из формы панели «Серия» (Л6). */
export interface VideoNames {
	title: string;
	show?: string;
	season?: number;
	episode?: number;
}

export type NamesError = "need-title" | "need-episode" | "bad-number";

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * Форма «Название в Words» (Л6, DECISIONS п. 231): сериал пуст — фильм, нужно название, сезон и
 * серия отбрасываются; сериал задан — нужна серия, сезон необязателен. Числа — целые 0–999.
 */
export function parseNames(form: {
	title: string;
	show: string;
	season: string;
	episode: string;
}): { ok: true; names: VideoNames } | { ok: false; error: NamesError } {
	const title = squash(form.title);
	const show = squash(form.show);
	const num = (text: string): number | undefined | null => {
		const value = text.trim();
		if (!value) return undefined;
		return /^\d{1,3}$/.test(value) ? Number(value) : null;
	};
	const season = num(form.season);
	const episode = num(form.episode);
	if (season === null || episode === null)
		return { ok: false, error: "bad-number" };
	if (!show)
		return title
			? { ok: true, names: { title } }
			: { ok: false, error: "need-title" };
	if (episode === undefined) return { ok: false, error: "need-episode" };
	return {
		ok: true,
		names: {
			title,
			show,
			episode,
			...(season !== undefined && { season }),
		},
	};
}

/** Дорожка в кэше (SPEC §5, `tracks`): вывод парсера до очистки — очистка в ядре (DECISIONS п. 39). */
export interface TrackRecord {
	key: string;
	videoKey: string;
	trackId: string;
	lang: string;
	kind: TrackKind;
	cues: Cue[];
	/** Поток слов автосубтитров; `cues` — его эвристическая нарезка (F1, этап 11). */
	words?: AsrWord[];
	fetchedAt: number;
}

export const videoKey = (platform: Platform, videoId: string) =>
	`${platform}:${videoId}`;

/** Свой id дорожки: язык и вид. У Netflix `trackId` плеера свой у каждой серии, у YouTube его нет вовсе. */
export const trackIdOf = (lang: string, kind: TrackKind) =>
	`${lang.toLowerCase()}.${kind}`;

export function parseTrackId(
	id: string,
): { lang: string; kind: TrackKind } | null {
	const match = /^(.+)\.(human|asr|cc|file)$/.exec(id);
	return match?.[1] && match[2]
		? { lang: match[1], kind: match[2] as TrackKind }
		: null;
}

export const trackKey = (video: string, trackId: string) =>
	`${video}:${trackId}`;

/**
 * Дорожка покрывает видео: последняя реплика — не раньше середины. Субтитры трейлера, пойманные
 * на главной Netflix (DECISIONS п. 49), кончаются в первые минуты. Длительность неизвестна — не судим.
 */
export const coversVideo = (endMs: number, durationMs: number) =>
	!durationMs || endMs >= durationMs / 2;

const DECK_MAX = 60;
export const HEAR_SUFFIX = " · на слух";

// Обрезаем только название: суффикс входит в лимит (F9).
function clipName(name: string, suffix: string): string {
	const room = DECK_MAX - suffix.length;
	// Одинокий суррогат (разрезанный эмодзи) Words может не принять вместе со всем пакетом.
	const cut = name
		.slice(0, room - 1)
		.replace(/\p{Cs}$/u, "")
		.trimEnd();
	return (name.length > room ? `${cut}…` : name) + suffix;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Код серии: S02E05, без сезона — E05. У фильма и видео YouTube кода нет. */
export function episodeCode(video: VideoMeta): string | null {
	if (!video.show || video.episode === undefined) return null;
	return video.season !== undefined
		? `S${pad(video.season)}E${pad(video.episode)}`
		: `E${pad(video.episode)}`;
}

/**
 * Колода для экспорта (F9): `parent` — колода верхнего уровня, `name` — дочерняя или единственная.
 * Серия — `Сериал › S02E05`, фильм — `Название`, YouTube — `Канал › Название`.
 */
export function deckPath(
	video: VideoMeta,
	hear = false,
): { parent?: string; name: string } {
	const suffix = hear ? HEAR_SUFFIX : "";
	const code = episodeCode(video);
	if (video.show && code) {
		return { parent: clipName(video.show, ""), name: clipName(code, suffix) };
	}
	const title = video.title || video.videoId;
	if (video.channel)
		return {
			parent: clipName(video.channel, ""),
			name: clipName(title, suffix),
		};
	return { name: clipName(title, suffix) };
}

/**
 * Основа имени файла (F9, F11): без символов, которые не любит `chrome.downloads` — управляющих,
 * невидимых (склейка эмодзи, метки направления), одиноких суррогатов; точки по краям срезаны.
 */
export function fileBase(video: VideoMeta): string {
	const { parent, name } = deckPath(video);
	const base = (parent ? `${parent} ${name}` : name)
		.replace(/[\\/:*?"<>|~\p{Cc}\p{Cf}\p{Cs}]/gu, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^[. ]+|[. ]+$/g, "");
	return base || "Words EX";
}
