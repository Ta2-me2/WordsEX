import { defineContentScript } from "#imports";
import { BRIDGE } from "../adapters/platforms/bridge";
import { post } from "../adapters/platforms/netflix/bridge";
import { createNetflixChrome } from "../adapters/platforms/netflix/controls";
import { createNetflixPlayer } from "../adapters/platforms/netflix/player";
import { createNetflixSource } from "../adapters/platforms/netflix/source";
import { mountOverlay } from "../core/overlay/mount";
import { mountPowerMenu } from "../core/overlay/power";
import { startSession } from "../core/session";
import { loadTabState, pageSessionStorage } from "../core/tab-state";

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
		const found = await whenPlayer();
		const { container } = found;
		let { video } = found;
		const player = createNetflixPlayer(video, (op, ms) =>
			post({ source: BRIDGE, type: "cmd", op, ms }),
		);
		const overlay = mountOverlay(container, {
			nativeCss: ".player-timedtext{display:none!important}",
		});
		const tab = loadTabState(pageSessionStorage());
		createNetflixChrome(container).placeButton(mountPowerMenu(container, tab));
		// Новая серия — новый `<video>` в div с id серии (разметка 3a): переключаем плеер на него.
		setInterval(() => {
			const next = container.querySelector("video");
			if (!next || next === video) return;
			video = next;
			if (import.meta.env.DEV)
				console.info("[Words EX] новый <video> на странице");
			player.setVideo(next);
		}, POLL_MS);
		startSession({
			player,
			overlay,
			tab,
			source: createNetflixSource(),
			label: "Netflix, английская дорожка",
		});
	},
});
