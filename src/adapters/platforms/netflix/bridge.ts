import type { LangCode } from "../../../core/languages";
import type { LangPrefs, PickReason } from "../../../core/track-pick";
import {
	type BRIDGE,
	type CommonMessage,
	onBridge,
	postBridge,
	type TrackMessage,
} from "../bridge";

export type PlayerOp = "seek" | "play" | "pause";

/** Язык видео (F17, Я2b) от MAIN: что выбрано и что звучит — для панели «Серия». */
export interface NetflixLangInfo {
	videoId: string;
	/** Язык выбранной дорожки; нет её — `null`. */
	lang: LangCode | null;
	options: LangCode[];
	reason: PickReason;
	/** Язык звучащей озвучки; не из Words или не узнать — `null`. */
	speech: LangCode | null;
	/** Язык оригинальной озвучки (`isNative`). */
	original: LangCode | null;
}

export type NetflixMessage =
	| CommonMessage
	| TrackMessage<{ ttml: string }>
	| { source: typeof BRIDGE; type: "cmd"; op: PlayerOp; ms?: number }
	// Изучаемые языки и выбор в панели (контент-скрипт → MAIN): MAIN не видит `chrome.storage`.
	| ({ source: typeof BRIDGE; type: "langs"; videoId: string } & LangPrefs)
	| ({ source: typeof BRIDGE; type: "lang" } & NetflixLangInfo);

export const post = (msg: NetflixMessage) => postBridge(msg);

export const onMessage = (cb: (msg: NetflixMessage) => void) =>
	onBridge<NetflixMessage>(cb);
