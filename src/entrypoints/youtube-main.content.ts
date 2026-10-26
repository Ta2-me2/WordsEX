import { defineContentScript } from "#imports";
import { askCache, BRIDGE } from "../adapters/platforms/bridge";
import {
	type VideoDetails,
	youtubeMeta,
} from "../adapters/platforms/youtube/meta";
import type { BridgeMessage } from "../adapters/platforms/youtube/source";
import {
	type CaptionTrack,
	json3Url,
	pickHumanEnglish,
	youtubeTrackId,
} from "../adapters/platforms/youtube/tracks";

interface YtPlayer extends HTMLElement {
	getPlayerResponse?: () => {
		videoDetails?: VideoDetails;
		captions?: {
			playerCaptionsTracklistRenderer?: { captionTracks?: CaptionTrack[] };
		};
	};
	toggleSubtitles?: () => void;
}

const POT_WAIT_MS = 5000;

// MAIN world на document_start: ловим `pot` из запроса самого плеера к timedtext (F1).
export default defineContentScript({
	matches: ["*://*.youtube.com/*"],
	world: "MAIN",
	runAt: "document_start",
	main() {
		let pot: string | null = null;
		let potWaiters: (() => void)[] = [];

		const noteUrl = (raw: string) => {
			if (!raw.includes("/api/timedtext")) return;
			const found = new URL(raw, location.href).searchParams.get("pot");
			if (!found) return;
			pot = found;
			for (const wake of potWaiters) wake();
			potWaiters = [];
		};

		const nativeFetch = window.fetch;
		window.fetch = function (input, init) {
			noteUrl(
				typeof input === "string"
					? input
					: input instanceof URL
						? input.href
						: input.url,
			);
			return nativeFetch.call(this, input, init);
		};
		const nativeOpen = XMLHttpRequest.prototype.open;
		XMLHttpRequest.prototype.open = function (
			this: XMLHttpRequest,
			method: string,
			url: string | URL,
			...rest: [boolean?, string?, string?]
		) {
			noteUrl(String(url));
			return nativeOpen.call(this, method, url, ...(rest as [boolean]));
		} as typeof XMLHttpRequest.prototype.open;

		const post = (msg: BridgeMessage) => window.postMessage(msg, "*");

		// Если плеер сам timedtext не запрашивал, один раз включаем и выключаем CC.
		const waitForPot = (player: YtPlayer) =>
			new Promise<void>((resolve) => {
				if (pot) return resolve();
				potWaiters.push(resolve);
				setTimeout(resolve, POT_WAIT_MS);
				player.toggleSubtitles?.();
				setTimeout(() => player.toggleSubtitles?.(), 300);
			});

		// Выключено (F2): ни трюка с CC, ни загрузки субтитров.
		let on = false;
		let generation = 0;
		const load = async () => {
			const mine = ++generation;
			post({ source: BRIDGE, type: "reset" });
			const player = document.getElementById("movie_player") as YtPlayer | null;
			const response = player?.getPlayerResponse?.();
			const meta = youtubeMeta(response?.videoDetails);
			if (!player || !response || !meta) return;
			const { videoId } = meta;
			post({ source: BRIDGE, type: "video", meta });
			const track = pickHumanEnglish(
				response.captions?.playerCaptionsTracklistRenderer?.captionTracks,
			);
			if (!track) return post({ source: BRIDGE, type: "no-track", videoId });
			const trackId = youtubeTrackId(track);
			// Дорожка в кэше — ни трюка с CC, ни запроса json3: её отдаст контент-скрипт.
			if (
				(await askCache(videoId, trackId, meta.durationMs)) ||
				mine !== generation
			)
				return;
			try {
				await waitForPot(player);
				const res = await nativeFetch(json3Url(track, pot));
				const json = await res.json();
				if (mine === generation)
					post({ source: BRIDGE, type: "track", videoId, trackId, json });
			} catch (error) {
				console.warn("[Words EX] субтитры не загрузились", error);
				if (mine === generation)
					post({ source: BRIDGE, type: "no-track", videoId });
			}
		};

		document.addEventListener("yt-navigate-finish", () => {
			if (on) void load();
		});
		window.addEventListener("message", (event) => {
			const msg = event.data as BridgeMessage | undefined;
			if (
				event.source !== window ||
				msg?.source !== BRIDGE ||
				msg.type !== "power"
			)
				return;
			on = msg.on;
			// Включили — загружаем; выключили — отменяем загрузку, если она идёт.
			if (on) void load();
			else generation++;
		});
		console.info("[Words EX] youtube.main");
	},
});
