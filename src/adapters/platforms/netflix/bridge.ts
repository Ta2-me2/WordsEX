import {
	type BRIDGE,
	type CommonMessage,
	onBridge,
	postBridge,
	type TrackMessage,
} from "../bridge";

export type PlayerOp = "seek" | "play" | "pause";

export type NetflixMessage =
	| CommonMessage
	| TrackMessage<{ ttml: string }>
	| { source: typeof BRIDGE; type: "cmd"; op: PlayerOp; ms?: number };

export const post = (msg: NetflixMessage) => postBridge(msg);

export const onMessage = (cb: (msg: NetflixMessage) => void) =>
	onBridge<NetflixMessage>(cb);
