import type { Cue } from "../../../core/cues";
import type { SubtitleSource } from "../../../core/ports";
import { parseJson3 } from "./json3";

export const BRIDGE = "words-ex";

export type BridgeMessage =
	| { source: typeof BRIDGE; type: "hello" }
	| { source: typeof BRIDGE; type: "reset" }
	| { source: typeof BRIDGE; type: "track"; videoId: string; json: unknown }
	| { source: typeof BRIDGE; type: "no-track"; videoId: string };

// MAIN-скрипт ловит `pot` и качает json3, сюда он приходит через postMessage.
export function createYoutubeSource(): SubtitleSource {
	const trackCbs: ((cues: Cue[] | null, videoId: string) => void)[] = [];
	const resetCbs: (() => void)[] = [];
	window.addEventListener("message", (event) => {
		if (event.source !== window) return;
		const msg = event.data as BridgeMessage | undefined;
		if (msg?.source !== BRIDGE) return;
		if (msg.type === "reset") for (const cb of resetCbs) cb();
		else if (msg.type === "no-track")
			for (const cb of trackCbs) cb(null, msg.videoId);
		else if (msg.type === "track") {
			const cues = parseJson3(msg.json);
			for (const cb of trackCbs) cb(cues.length ? cues : null, msg.videoId);
		}
	});
	// Контент-скрипт стартует позже MAIN: просим прислать дорожку ещё раз.
	const hello: BridgeMessage = { source: BRIDGE, type: "hello" };
	window.postMessage(hello, "*");
	return {
		onTrack: (cb) => void trackCbs.push(cb),
		onReset: (cb) => void resetCbs.push(cb),
	};
}
