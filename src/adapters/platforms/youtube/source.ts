import type { SubtitleSource, VideoStore } from "../../../core/ports";
import {
	type CommonMessage,
	onBridge,
	postBridge,
	type TrackMessage,
} from "../bridge";
import { createCachedSource } from "../cache";
import { parseJson3 } from "./json3";

export type BridgeMessage = CommonMessage | TrackMessage<{ json: unknown }>;

// MAIN-скрипт ловит `pot` и качает json3, сюда он приходит через postMessage.
export function createYoutubeSource(store: VideoStore): SubtitleSource {
	return createCachedSource<{ json: unknown }>({
		platform: "youtube",
		store,
		parse: (msg) => parseJson3(msg.json),
		onMessage: onBridge,
		post: postBridge,
	});
}
