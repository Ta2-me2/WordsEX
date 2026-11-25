import { parseTtml } from "../../../core/formats/ttml";
import type { SubtitleSource, VideoStore } from "../../../core/ports";
import { createCachedSource } from "../cache";
import { onMessage, post } from "./bridge";

// MAIN забирает TTML из загрузки плеера и присылает сырой строкой, парсим здесь (DECISIONS п. 19, 26).
export function createNetflixSource(store: VideoStore): SubtitleSource {
	return createCachedSource<{ ttml: string }>({
		platform: "netflix",
		store,
		parse: (msg) => ({ cues: parseTtml(msg.ttml).cues }),
		onMessage,
		post,
	});
}
