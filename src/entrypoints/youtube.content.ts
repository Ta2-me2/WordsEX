import { defineContentScript } from "#imports";
import { createYoutubePlayer } from "../adapters/platforms/youtube/player";
import { createYoutubeSource } from "../adapters/platforms/youtube/source";
import { mountOverlay } from "../core/overlay/mount";
import { startSession } from "../core/session";

const POLL_MS = 250;

// Ждём элементы плеера: на SPA-странице они появляются не сразу.
function whenPlayer(): Promise<{
	video: HTMLVideoElement;
	container: HTMLElement;
}> {
	return new Promise((resolve) => {
		const timer = setInterval(() => {
			const container = document.getElementById("movie_player");
			const video = container?.querySelector("video");
			if (container && video) {
				clearInterval(timer);
				resolve({ video, container });
			}
		}, POLL_MS);
	});
}

export default defineContentScript({
	matches: ["*://*.youtube.com/*"],
	async main() {
		console.info("[Words EX] youtube.content");
		const { video, container } = await whenPlayer();
		const player = createYoutubePlayer(video);
		const overlay = mountOverlay(container, {
			nativeCss: ".ytp-caption-window-container{display:none!important}",
		});
		// Источник создаём после плеера: он сразу просит MAIN прислать дорожку.
		startSession({
			player,
			overlay,
			source: createYoutubeSource(),
			label: "YouTube, дорожка от людей",
		});
	},
});
