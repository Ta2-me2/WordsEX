import { defineContentScript } from "#imports";
import { BRIDGE } from "../adapters/platforms/bridge";
import { post } from "../adapters/platforms/netflix/bridge";
import { createNetflixPlayer } from "../adapters/platforms/netflix/player";
import { createNetflixSource } from "../adapters/platforms/netflix/source";
import { mountOverlay } from "../core/overlay/mount";
import { startSession } from "../core/session";

const POLL_MS = 250;

// Ждём плеер: на SPA-странице он появляется только на /watch.
// `.watch-video` — тот же элемент, что Netflix разворачивает на весь экран (разведка 2a).
function whenPlayer(): Promise<{
	video: HTMLVideoElement;
	container: HTMLElement;
}> {
	return new Promise((resolve) => {
		const timer = setInterval(() => {
			const container = document.querySelector<HTMLElement>(".watch-video");
			const video = container?.querySelector("video");
			if (container && video) {
				clearInterval(timer);
				resolve({ video, container });
			}
		}, POLL_MS);
	});
}

export default defineContentScript({
	matches: ["*://*.netflix.com/*"],
	async main() {
		console.info("[Words EX] netflix.content");
		const { video, container } = await whenPlayer();
		const player = createNetflixPlayer(video, (op, ms) =>
			post({ source: BRIDGE, type: "cmd", op, ms }),
		);
		const overlay = mountOverlay(container, {
			nativeCss: ".player-timedtext{display:none!important}",
		});
		startSession({
			player,
			overlay,
			source: createNetflixSource(),
			label: "Netflix, английская дорожка",
		});
	},
});
