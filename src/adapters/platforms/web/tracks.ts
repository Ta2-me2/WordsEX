import type { ParsedSubtitles } from "../../../core/formats/parse";
import {
	pickEnglishTrack,
	type TrackCandidate,
	webTrackKind,
} from "../../../core/track-choice";
import type { TrackKind } from "../../../core/video";

// Выбор дорожки сайта среди пойманных (этап Л3): тонкий слой над `core/track-choice.ts`.

/** Пойманная и разобранная дорожка: что о ней знает кадр. */
export interface LoadedTrack {
	/** Непрозрачный id (`url:…`, `tt:N`). */
	id: string;
	url: string;
	/** Подпись `<track>`; нет — пустая строка. */
	label: string;
	/** `srclang` `<track>`; нет — пустая строка. */
	srclang: string;
	parsed: ParsedSubtitles;
	/** Когда кадр впервые увидел дорожку, мс. */
	seenAt: number;
	/** Дорожка прежнего видео: после смены видео в выборе не участвует (DECISIONS п. 211). */
	stale: boolean;
}

/**
 * Английская дорожка для просмотра: язык, SDH и комментарий решает `pickEnglishTrack`. `includeStale` —
 * брать и дорожки прежнего видео (ложная смена `blob:`). Нет подходящей — `null`.
 */
export function chooseWebTrack(
	tracks: readonly LoadedTrack[],
	durationMs: number,
	includeStale: boolean,
): { pick: LoadedTrack; kind: TrackKind } | null {
	const pool = tracks.filter((track) => includeStale || !track.stale);
	const candidates: TrackCandidate[] = pool.map((track) => ({
		id: track.id,
		label: track.label,
		srclang: track.srclang,
		url: track.url,
		fileLang: track.parsed.lang,
		cues: track.parsed.cues,
	}));
	const { id, verdicts } = pickEnglishTrack(candidates, durationMs);
	const pick = pool.find((track) => track.id === id);
	const verdict = verdicts.find((v) => v.id === id);
	return pick && verdict ? { pick, kind: webTrackKind(verdict) } : null;
}
