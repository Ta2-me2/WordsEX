import type { ParsedSubtitles } from "../../../core/formats/parse";
import {
	judgeTracks,
	pickEnglishTrack,
	type Reject,
	type TrackCandidate,
	webTrackKind,
} from "../../../core/track-choice";
import type { TrackKind } from "../../../core/video";

// Выбор дорожки сайта среди пойманных (этапы Л3, Л5): тонкий слой над `core/track-choice.ts`.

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
	/** `contentKey(parsed.cues)`: по нему запоминается выбор в панели (Л5) — адрес бывает подписанным. */
	hash: string;
	/** Когда кадр впервые увидел дорожку, мс. */
	seenAt: number;
	/** Дорожка прежнего видео: после смены видео в выборе не участвует (DECISIONS п. 211). */
	stale: boolean;
}

const candidateOf = (track: LoadedTrack): TrackCandidate => ({
	id: track.id,
	label: track.label,
	srclang: track.srclang,
	url: track.url,
	fileLang: track.parsed.lang,
	cues: track.parsed.cues,
});

/**
 * Дорожка для просмотра. `pick` — хеш дорожки, выбранной в панели (Л5): есть среди пойманных — берём
 * её, даже если автовыбор её отверг (комментарий, не английская). Иначе язык, SDH и комментарий
 * решает `pickEnglishTrack`. `includeStale` — брать и дорожки прежнего видео (ложная смена `blob:`).
 * Нет подходящей — `null`.
 */
export function chooseWebTrack(
	tracks: readonly LoadedTrack[],
	durationMs: number,
	includeStale: boolean,
	pick: string | null = null,
): { pick: LoadedTrack; kind: TrackKind; by: "auto" | "pick" } | null {
	const pool = tracks.filter((track) => includeStale || !track.stale);
	const { id, verdicts } = pickEnglishTrack(pool.map(candidateOf), durationMs);
	const kindOf = (track: LoadedTrack): TrackKind | null => {
		const verdict = verdicts.find((v) => v.id === track.id);
		return verdict ? webTrackKind(verdict) : null;
	};
	if (pick !== null) {
		const chosen = pool.find((track) => track.hash === pick);
		const kind = chosen && kindOf(chosen);
		if (chosen && kind) return { pick: chosen, kind, by: "pick" };
	}
	const auto = pool.find((track) => track.id === id);
	const kind = auto && kindOf(auto);
	return auto && kind ? { pick: auto, kind, by: "auto" } : null;
}

/** Строка списка дорожек в панели «Серия» (Л5). */
export interface TrackRow {
	hash: string;
	label: string;
	lang: string | null;
	cues: number;
	/** Первая непустая реплика, до 80 символов. */
	first: string;
	/** Почему автовыбор дорожку не взял бы; `null` — мог бы. */
	reject: Reject | null;
}

const LABEL_MAX = 40;
const FIRST_MAX = 80;

const clip = (text: string, max: number) =>
	text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** Имя файла из адреса: последний сегмент пути; нет — пусто. */
function fileName(url: string): string {
	let path: string;
	try {
		path = new URL(url).pathname;
	} catch {
		return "";
	}
	const last = path.split("/").filter(Boolean).at(-1) ?? "";
	try {
		return decodeURIComponent(last);
	} catch {
		return last;
	}
}

/** Дорожки этого видео для выбора в панели: без дорожек прежнего видео и без дублей по тексту. */
export function trackRows(
	tracks: readonly LoadedTrack[],
	durationMs: number,
): TrackRow[] {
	const seen = new Set<string>();
	const fresh = tracks.filter((track) => {
		if (track.stale || seen.has(track.hash)) return false;
		seen.add(track.hash);
		return true;
	});
	const verdicts = judgeTracks(fresh.map(candidateOf), durationMs);
	return fresh.map((track, i) => {
		const verdict = verdicts[i];
		const name = fileName(track.url);
		const first =
			track.parsed.cues
				.map((cue) => cue.text.replace(/\s*\n\s*/g, " ").trim())
				.find(Boolean) ?? "";
		return {
			hash: track.hash,
			label:
				track.label.trim() || (name ? clip(name, LABEL_MAX) : `Track ${i + 1}`),
			lang: verdict?.lang ?? null,
			cues: track.parsed.cues.length,
			first: clip(first, FIRST_MAX),
			reject: verdict?.reject ?? null,
		};
	});
}
