import type { VideoDetails } from "./meta";
import { type CaptionTrack, pickEnglish } from "./tracks";

/** Что знает плеер о субтитрах видео: по этому решается, показать ли кнопку Practice (F16). */
export interface Captions {
	videoId: string;
	/** Английская дорожка; нет её или это эфир — `null`: кнопки нет. */
	kind: "human" | "asr" | null;
	/** Язык речи по ASR-дорожке (S1, DECISIONS п. 250); нет ASR — поля нет. */
	speechLang?: string;
	title: string;
	/** Длина по данным плеера; неизвестна — 0. */
	durationMs: number;
}

/** `getPlayerResponse()`: только то, что нам нужно. */
export interface PlayerResponse {
	videoDetails?: VideoDetails & { isLive?: boolean; isUpcoming?: boolean };
	captions?: {
		playerCaptionsTracklistRenderer?: { captionTracks?: CaptionTrack[] };
	};
}

/** `null` — данные ещё чужого видео (SPA-переход): подождать. */
export function captionsOf(
	response: PlayerResponse | undefined,
	videoId: string,
): Captions | null {
	const details = response?.videoDetails;
	if (details?.videoId !== videoId) return null;
	const seconds = Number(details.lengthSeconds);
	const tracks =
		response?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
	const asr = tracks.filter((track) => track.kind === "asr");
	const speech =
		asr.find((track) => /^en(-|$)/i.test(track.languageCode)) ?? asr[0];
	const english =
		details.isLive || details.isUpcoming ? null : pickEnglish(tracks);
	return {
		videoId,
		kind: !english ? null : english.kind === "asr" ? "asr" : "human",
		...(speech && { speechLang: speech.languageCode }),
		title: details.title?.trim() ?? "",
		durationMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0,
	};
}
