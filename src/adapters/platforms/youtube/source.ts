import { segmentWords } from "../../../core/asr";
import type { SubtitleSource, VideoStore } from "../../../core/ports";
import { parseTrackId } from "../../../core/video";
import {
	type CommonMessage,
	onBridge,
	postBridge,
	type TrackMessage,
} from "../bridge";
import { createCachedSource } from "../cache";
import { parseAsrJson3, parseJson3 } from "./json3";

export type BridgeMessage = CommonMessage | TrackMessage<{ json: unknown }>;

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
