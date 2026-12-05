import { segmentWords } from "../../../core/asr";
import type { SubtitleSource, VideoStore } from "../../../core/ports";
import { parseTrackId } from "../../../core/video";
import {
	type BRIDGE,
	type CommonMessage,
	onBridge,
	postBridge,
	type TrackMessage,
} from "../bridge";
import { createCachedSource } from "../cache";
import type { Captions } from "./captions";
import { parseAsrJson3, parseJson3 } from "./json3";
import type { LangPrefs } from "./tracks";

export type BridgeMessage =
	| CommonMessage
	| TrackMessage<{ json: unknown }>
	/** Субтитры видео для кнопки Practice (F16); ничего не грузит. */
	| ({ source: typeof BRIDGE; type: "captions" } & Captions)
	| { source: typeof BRIDGE; type: "captions-ask" }
	/** Изучаемые языки и выбор в панели для видео (F17): шлёт контент-скрипт, MAIN выбирает дорожку. */
	| ({ source: typeof BRIDGE; type: "langs"; videoId: string } & LangPrefs);

// MAIN-скрипт ловит `pot` и качает json3, сюда он приходит через postMessage.
// Автосубтитры — поток слов и его эвристическая нарезка (F1).
export function createYoutubeSource(store: VideoStore): SubtitleSource {
	return createCachedSource<{ json: unknown }>({
		platform: "youtube",
		store,
		parse: (msg) => {
			if (parseTrackId(msg.trackId)?.kind !== "asr")
				return { cues: parseJson3(msg.json) };
			const words = parseAsrJson3(msg.json);
			return { cues: segmentWords(words), words };
		},
		onMessage: onBridge,
		post: postBridge,
	});
}
