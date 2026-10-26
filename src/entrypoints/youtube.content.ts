import { defineContentScript } from "#imports";
import { createYoutubeChrome } from "../adapters/platforms/youtube/controls";
import { createYoutubePlayer } from "../adapters/platforms/youtube/player";
import { createYoutubeSource } from "../adapters/platforms/youtube/source";
import { extensionSettings } from "../adapters/settings";
import { sendTabStatus } from "../adapters/tab-status";
import { loadTranslatorChoice } from "../adapters/translators/choice";
import {
	batchSizeOverride,
	createTranslatorPack,
} from "../adapters/translators/pack";
import { loadDisplay } from "../core/display";
import { watchEpisode } from "../core/episode-status";
import { mountOverlay } from "../core/overlay/mount";
import { mountPowerMenu } from "../core/overlay/power";
import { startSession } from "../core/session";
import { loadTabState, pageSessionStorage } from "../core/tab-state";
import { createTranslation } from "../core/translate-runner";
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
		const tab = loadTabState(pageSessionStorage());
		const db = createDbClient();
		const translation = createTranslation({
			pack: createTranslatorPack(),
			store: db,
			choice: loadTranslatorChoice(),
			position: () => player.currentMs(),
			retry: { online: () => navigator.onLine },
			batchSize: batchSizeOverride(),
		});
		const display = loadDisplay(extensionSettings());
		const overlay = mountOverlay(container, {
			nativeCss: ".ytp-caption-window-container{display:none!important}",
			translation: { control: translation, mode: tab.mode, display },
		});
		createYoutubeChrome(container).placeButton(
			// Над панелью плеера: ~35 px в окне, ~70 px с кнопками лайков на весь экран.
			mountPowerMenu(container, tab, { ...translation, display }, "80px")
				.button,
		);
		const { subtitles } = startSession({
			player,
			overlay,
			tab,
			source: createYoutubeSource(db),
			label: "YouTube, дорожка от людей или автосубтитры",
			translation,
		});
		watchEpisode(
			{ enabled: tab.enabled, subtitles, translation },
			sendTabStatus,
		);
	},
});
