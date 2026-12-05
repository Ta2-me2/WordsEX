import { type LangCode, langOfCode } from "../../../core/languages";
import {
	type LangPrefs,
	type LangTrack,
	pickTrack,
	type TrackPick,
} from "../../../core/track-pick";
import { trackIdOf } from "../../../core/video";

export interface CaptionTrack {
	baseUrl: string;
	languageCode: string;
	kind?: string;
}

export { ENGLISH_PREFS, type LangPrefs } from "../../../core/track-pick";

/**
 * Дорожка видео по языку (F1, F17): язык из панели → язык звука среди изучаемых → от людей →
 * автосубтитры. Дорожки не на языках Words не участвуют.
 */
export function pickYoutubeTrack(
	tracks: readonly CaptionTrack[] | undefined,
	speech: LangCode | null,
	prefs: LangPrefs,
): TrackPick<CaptionTrack> {
	const candidates: LangTrack<CaptionTrack>[] = [];
	for (const track of tracks ?? []) {
		const lang = langOfCode(track.languageCode);
		if (lang)
			candidates.push({
				lang,
				kind: track.kind === "asr" ? "asr" : "human",
				ref: track,
			});
	}
	return pickTrack({ tracks: candidates, speech, ...prefs });
}

/** Свой id дорожки (DECISIONS п. 44): `en.human` или `en.asr`. */
export const youtubeTrackId = (track: CaptionTrack) =>
	trackIdOf(track.languageCode, track.kind === "asr" ? "asr" : "human");

export function json3Url(track: CaptionTrack, pot: string | null): string {
	const url = new URL(track.baseUrl, "https://www.youtube.com");
	url.searchParams.set("fmt", "json3");
	if (pot) {
		url.searchParams.set("pot", pot);
		url.searchParams.set("c", "WEB");
	}
	return url.toString();
}
