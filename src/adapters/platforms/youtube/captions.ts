import type { LangCode } from "../../../core/languages";
import type { PickReason } from "../../../core/track-pick";
import { type AudioResponse, originalAudioLang, speechLangOf } from "./audio";
import type { VideoDetails } from "./meta";
import {
	type CaptionTrack,
	ENGLISH_PREFS,
	type LangPrefs,
	pickYoutubeTrack,
} from "./tracks";

/** Что знает плеер о субтитрах и языке видео: кнопка Practice (F16) и строка «Язык видео» (F17). */
export interface Captions {
	videoId: string;
	/** Выбранная дорожка; нет её или это эфир — `null`: кнопки нет. */
	kind: "human" | "asr" | null;
	/** Язык выбранной дорожки. */
	lang?: LangCode;
	/** Язык звука (DECISIONS п. 263, 264); не узнать — поля нет. */
	speechLang?: LangCode;
	/** Почему выбран этот язык или почему дорожки нет. */
	reason: PickReason;
	/** Языки дорожек видео: изучаемые сверху. */
	options: LangCode[];
	/** Язык оригинальной озвучки, если озвучек несколько. */
	original?: LangCode;
	title: string;
	/** Длина по данным плеера; неизвестна — 0. */
	durationMs: number;
}

/** `getPlayerResponse()`: только то, что нам нужно. */
export interface PlayerResponse extends AudioResponse {
	videoDetails?: VideoDetails & { isLive?: boolean; isUpcoming?: boolean };
	captions?: {
		playerCaptionsTracklistRenderer?: { captionTracks?: CaptionTrack[] };
	};
}

/**
 * `null` — данные ещё чужого видео (SPA-переход): подождать. `playing` — язык звучащей озвучки
 * (`getAudioTrack()`), до запуска — `null`.
 */
export function captionsOf(
	response: PlayerResponse | undefined,
	videoId: string,
	playing: LangCode | null = null,
	prefs: LangPrefs = ENGLISH_PREFS,
): Captions | null {
	const details = response?.videoDetails;
	if (details?.videoId !== videoId) return null;
	const seconds = Number(details.lengthSeconds);
	const tracks =
		response?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
	const speech = speechLangOf(response, playing);
	const original = originalAudioLang(response);
	const pick = pickYoutubeTrack(tracks, speech, prefs);
	const live = details.isLive || details.isUpcoming;
	const track = live ? null : pick.track;
	return {
		videoId,
		kind: !track ? null : track.kind === "asr" ? "asr" : "human",
		...(track && pick.lang && { lang: pick.lang }),
		...(speech && { speechLang: speech }),
		reason: pick.reason,
		options: live ? [] : pick.options,
		...(original && { original }),
		title: details.title?.trim() ?? "",
		durationMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0,
	};
}
