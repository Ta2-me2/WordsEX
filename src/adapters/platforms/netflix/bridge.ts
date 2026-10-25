import { BRIDGE, type CommonMessage } from "../bridge";

export type PlayerOp = "seek" | "play" | "pause";

export type NetflixMessage =
	| CommonMessage
	| { source: typeof BRIDGE; type: "track"; videoId: string; ttml: string }
	| { source: typeof BRIDGE; type: "cmd"; op: PlayerOp; ms?: number };

export function post(msg: NetflixMessage) {
	window.postMessage(msg, "*");
}

export function onMessage(cb: (msg: NetflixMessage) => void) {
	window.addEventListener("message", (event) => {
		if (event.source !== window) return;
		const msg = event.data as NetflixMessage | undefined;
		if (msg?.source === BRIDGE) cb(msg);
	});
}
