import type { Cue } from "../../../core/cues";
import type { SubtitleSource } from "../../../core/ports";
import { BRIDGE } from "../bridge";
import { onMessage, post } from "./bridge";
import { parseTtml } from "./ttml";

// MAIN забирает TTML из загрузки плеера и присылает сырой строкой, парсим здесь (DECISIONS п. 19, 26).
export function createNetflixSource(): SubtitleSource {
	const trackCbs: ((cues: Cue[] | null, videoId: string) => void)[] = [];
	const resetCbs: (() => void)[] = [];
	onMessage((msg) => {
		if (msg.type === "reset") for (const cb of resetCbs) cb();
		else if (msg.type === "no-track")
			for (const cb of trackCbs) cb(null, msg.videoId);
		else if (msg.type === "track") {
			const { cues } = parseTtml(msg.ttml);
			for (const cb of trackCbs) cb(cues.length ? cues : null, msg.videoId);
		}
	});
	// Контент-скрипт стартует позже MAIN: просим прислать дорожку ещё раз.
	post({ source: BRIDGE, type: "hello" });
	return {
		onTrack: (cb) => void trackCbs.push(cb),
		onReset: (cb) => void resetCbs.push(cb),
	};
}
