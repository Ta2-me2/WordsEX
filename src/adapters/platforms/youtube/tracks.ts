import { trackIdOf } from "../../../core/video";

export interface CaptionTrack {
	baseUrl: string;
	languageCode: string;
	kind?: string;
}

/** Английская дорожка, написанная людьми. Автосубтитры (`kind: "asr"`) пока не берём. */
export function pickHumanEnglish(
	tracks: readonly CaptionTrack[] | undefined,
): CaptionTrack | null {
	return (
		tracks?.find(
			(track) => /^en(-|$)/i.test(track.languageCode) && track.kind !== "asr",
		) ?? null
	);
}

/** Свой id дорожки (DECISIONS п. 44): автосубтитры появятся на этапе 11. */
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
