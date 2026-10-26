import { defineContentScript } from "#imports";
import { createYoutubeChrome } from "../adapters/platforms/youtube/controls";
import { createYoutubePlayer } from "../adapters/platforms/youtube/player";
import { createYoutubeSource } from "../adapters/platforms/youtube/source";
import { mountOverlay } from "../core/overlay/mount";
import { mountPowerMenu } from "../core/overlay/power";
import { startSession } from "../core/session";
import { loadTabState, pageSessionStorage } from "../core/tab-state";
import { createDbClient } from "../db/messages";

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
		const tab = loadTabState(pageSessionStorage());
		createYoutubeChrome(container).placeButton(
			mountPowerMenu(container, tab).button,
		);
		startSession({
			player,
			overlay,
			tab,
			source: createYoutubeSource(createDbClient()),
			label: "YouTube, дорожка от людей",
		});
	},
});
