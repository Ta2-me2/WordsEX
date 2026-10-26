import { trackIdOf } from "../../../core/video";

export interface CaptionTrack {
	baseUrl: string;
	languageCode: string;
	kind?: string;
}

const isEnglish = (track: CaptionTrack) => /^en(-|$)/i.test(track.languageCode);

/** Английская дорожка (F1): написанная людьми, иначе автосубтитры (`kind: "asr"`), иначе `null`. */
export function pickEnglish(
	tracks: readonly CaptionTrack[] | undefined,
): CaptionTrack | null {
	const english = tracks?.filter(isEnglish) ?? [];
	return (
		english.find((track) => track.kind !== "asr") ??
		english.find((track) => track.kind === "asr") ??
		null
	);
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
