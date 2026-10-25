import { defineContentScript } from "#imports";
import { BRIDGE } from "../adapters/platforms/bridge";
import {
	type NetflixMessage,
	onMessage,
	post,
} from "../adapters/platforms/netflix/bridge";
import {
	fileMatches,
	pickTrack,
	type TextTrack,
} from "../adapters/platforms/netflix/tracks";
import { sniffTtml } from "../adapters/platforms/netflix/ttml";

interface NetflixPlayer {
	seek(ms: number): void;
	play(): void;
	pause(): void;
	getCurrentTime?(): number;
	getTimedTextTrackList?(): TextTrack[];
	getTimedTextTrack?(): TextTrack | null;
	setTimedTextTrack?(track: TextTrack): unknown;
}

interface CapturedFile {
	lang: string | null;
	textType: string | null;
	ttml: string;
}

const POLL_MS = 500;

// Внутренний API плеера (разведка 2a): только через него seek и pause не роняют плеер (M7375).
function netflixPlayer(): NetflixPlayer | null {
	try {
		const api = (
			window as unknown as {
				netflix?: {
					appContext?: {
						state?: {
							playerApp?: {
								getAPI?: () => {
									videoPlayer?: {
										getAllPlayerSessionIds?: () => string[];
										getVideoPlayerBySessionId?: (id: string) => NetflixPlayer;
									};
								};
							};
						};
					};
				};
			}
		).netflix?.appContext?.state?.playerApp?.getAPI?.().videoPlayer;
		const id = api?.getAllPlayerSessionIds?.()[0];
		return (id && api?.getVideoPlayerBySessionId?.(id)) || null;
	} catch {
		return null;
	}
}

const watchId = () => /\/watch\/(\d+)/.exec(location.pathname)?.[1] ?? null;

// Файл субтитров плеер качает с CDN целиком, без /range/ (разведка 2a).
const isCdnFile = (url: string) =>
	/\.nflxvideo\.net\//.test(url) && !/\/range\//.test(url);

// MAIN world на document_start: ловим TTML, когда его качает сам плеер, и управляем плеером (F1, DECISIONS п. 26).
export default defineContentScript({
	matches: ["*://*.netflix.com/*"],
	world: "MAIN",
	runAt: "document_start",
	main() {
		let videoId: string | null = null;
		let files: CapturedFile[] = [];
		let wanted: TextTrack | null = null;
		let switched = false;
		// Что ушло контент-скрипту о текущем видео: повторяем на его `hello`.
		let sent: NetflixMessage | null = null;
		const send = (msg: NetflixMessage) => {
			sent = msg;
			post(msg);
		};

		const capture = (url: string, text: string) => {
			if (!isCdnFile(url)) return;
			const head = sniffTtml(text);
			if (!head) return;
			files.push({ ...head, ttml: text });
			resolve();
		};

		// Выбираем дорожку по списку плеера и ждём её файл; если плеер качал другую — переключаем.
		const resolve = () => {
			if (!videoId || sent) return;
			const player = netflixPlayer();
			const list = player?.getTimedTextTrackList?.();
			if (!player || !list?.length) return;
			wanted ??= pickTrack(list);
			if (!wanted) {
				send({ source: BRIDGE, type: "no-track", videoId });
				return;
			}
			const target = wanted;
			const file = files.find((f) => fileMatches(target, f));
			if (file) {
				send({ source: BRIDGE, type: "track", videoId, ttml: file.ttml });
				return;
			}
			if (
				!switched &&
				player.getTimedTextTrack?.()?.trackId !== target.trackId
			) {
				switched = true;
				player.setTimedTextTrack?.(target);
			}
		};

		const reset = () => {
			videoId = watchId();
			files = [];
			wanted = null;
			switched = false;
			sent = null;
			post({ source: BRIDGE, type: "reset" });
		};

		const nativeFetch = window.fetch;
		window.fetch = function (input, init) {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.href
						: input.url;
			const result = nativeFetch.call(this, input, init);
			if (isCdnFile(url))
				void result
					.then((res) => res.clone().text())
					.then((text) => capture(url, text))
					.catch(() => {});
			return result;
		};
		const nativeOpen = XMLHttpRequest.prototype.open;
		XMLHttpRequest.prototype.open = function (
			this: XMLHttpRequest,
			method: string,
			url: string | URL,
			...rest: [boolean?, string?, string?]
		) {
			const href = String(url);
			if (isCdnFile(href))
				this.addEventListener("loadend", () => {
					try {
						const body = this.response as unknown;
						if (typeof body === "string") capture(href, body);
						else if (body instanceof ArrayBuffer)
							capture(href, new TextDecoder().decode(body));
					} catch {}
				});
			return nativeOpen.call(this, method, url, ...(rest as [boolean]));
		} as typeof XMLHttpRequest.prototype.open;

		onMessage((msg) => {
			if (msg.type === "hello") {
				// Контент-скрипт стартует позже MAIN: повторяем уже отправленное.
				if (sent) post(sent);
				else resolve();
			} else if (msg.type === "cmd") {
				const player = netflixPlayer();
				if (!player) {
					// Без API ничего не делаем: video.currentTime роняет плеер (M7375).
					console.warn("[Words EX] нет API плеера Netflix, команда пропущена");
					return;
				}
				if (msg.op === "seek" && msg.ms !== undefined) player.seek(msg.ms);
				else if (msg.op === "play") player.play();
				else if (msg.op === "pause") player.pause();
				if (import.meta.env.DEV && msg.op === "seek")
					setTimeout(() => {
						const video = document.querySelector("video");
						console.info(
							`[Words EX] seek ${msg.ms}: API ${player.getCurrentTime?.()} мс, video ${Math.round((video?.currentTime ?? 0) * 1000)} мс`,
						);
					}, 300);
			}
		});

		// SPA: смена /watch/<id> — новое видео. Пока дорожка не выбрана, опрашиваем плеер.
		setInterval(() => {
			if (watchId() !== videoId) reset();
			else resolve();
		}, POLL_MS);
		console.info("[Words EX] netflix.main");
	},
});
