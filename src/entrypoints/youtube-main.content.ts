import { defineContentScript } from "#imports";
import { askCache, BRIDGE } from "../adapters/platforms/bridge";
import { isAdShowing, whenNoAd } from "../adapters/platforms/youtube/ads";
import { hasJson3Text } from "../adapters/platforms/youtube/json3";
import {
	type VideoDetails,
	youtubeMeta,
} from "../adapters/platforms/youtube/meta";
import type { BridgeMessage } from "../adapters/platforms/youtube/source";
import {
	type CaptionTrack,
	json3Url,
	pickEnglish,
	youtubeTrackId,
} from "../adapters/platforms/youtube/tracks";
import {
	FALLBACK_CLIENT_VERSION,
	TRANSCRIPT_URL,
	transcriptParams,
	transcriptRequest,
	transcriptToJson3,
} from "../adapters/platforms/youtube/transcript";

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

		// Ручная проверка этапа 26: localStorage "words-ex:break" = "timedtext" (только json3) или "all".
		const broken = (level: "timedtext" | "all") => {
			if (!import.meta.env.DEV) return false;
			const value = localStorage.getItem("words-ex:break");
			return (
				value === "all" || (level === "timedtext" && value === "timedtext")
			);
		};
		// Данные последней SPA-навигации: в них есть параметры транскрипта (F1).
		let lastNav: unknown = null;

		// Ответ timedtext; пустой, битый или без текста — null (сбой pot, F1).
		const viaTimedtext = async (track: CaptionTrack): Promise<unknown> => {
			if (broken("timedtext")) return null;
			try {
				const res = await nativeFetch(json3Url(track, pot));
				if (!res.ok) return null;
				const body = await res.text();
				if (!body.trim()) return null;
				const json: unknown = JSON.parse(body);
				return hasJson3Text(json) ? json : null;
			} catch {
				return null;
			}
		};
		// Запасной путь (F1): транскрипт innertube той же страницы.
		const viaTranscript = async (
			videoId: string,
			asr: boolean,
		): Promise<unknown> => {
			if (broken("all")) return null;
			const w = window as unknown as {
				ytInitialData?: unknown;
				ytcfg?: { get?: (key: string) => unknown };
			};
			const params =
				transcriptParams(lastNav, videoId) ??
				transcriptParams(w.ytInitialData, videoId);
			if (!params) return null;
			const version = w.ytcfg?.get?.("INNERTUBE_CLIENT_VERSION");
			try {
				const res = await nativeFetch(
					TRANSCRIPT_URL,
					transcriptRequest(
						params,
						typeof version === "string" ? version : FALLBACK_CLIENT_VERSION,
					),
				);
				if (!res.ok) return null;
				return transcriptToJson3(await res.json(), asr);
			} catch {
				return null;
			}
		};

		// Выключено (F2): ни трюка с CC, ни загрузки субтитров.
		let on = false;
		let generation = 0;
		const load = async () => {
			const mine = ++generation;
			post({ source: BRIDGE, type: "reset" });
			const player = document.getElementById("movie_player") as YtPlayer | null;
			if (!player) return;
			// Реклама (F1): ответ плеера и CC в это время не наши.
			if (
				!(await whenNoAd(
					() => isAdShowing(player),
					() => mine === generation,
				))
			)
				return;
			const response = player?.getPlayerResponse?.();
			const meta = youtubeMeta(response?.videoDetails);
			if (!response || !meta) return;
			const { videoId } = meta;
			post({ source: BRIDGE, type: "video", meta });
			const track = pickEnglish(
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
			await waitForPot(player);
			let json = await viaTimedtext(track);
			if (!json && mine === generation) {
				console.warn("[Words EX] timedtext пуст — запасной путь: транскрипт");
				json = await viaTranscript(videoId, track.kind === "asr");
				if (json) console.info("[Words EX] субтитры из транскрипта");
			}
			if (mine !== generation) return;
			if (json) post({ source: BRIDGE, type: "track", videoId, trackId, json });
			else
				post({ source: BRIDGE, type: "no-track", videoId, reason: "broken" });
		};

		document.addEventListener("yt-navigate-finish", (event) => {
			lastNav = (event as CustomEvent).detail ?? null;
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
