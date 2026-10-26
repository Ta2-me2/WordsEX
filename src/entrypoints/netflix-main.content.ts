import { defineContentScript } from "#imports";
import { BRIDGE } from "../adapters/platforms/bridge";
import {
	type NetflixMessage,
	onMessage,
	post,
} from "../adapters/platforms/netflix/bridge";
import {
	carryOver,
	fileMatches,
	findSame,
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
	at: number;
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

// Финальный экран серии («Watch Credits / Next Episode», живая проверка 3b): плеер спрятан,
// и перемотка через API идёт «за кадром» — видео стоит, панели нет. Наши ← до Netflix не доходят,
// поэтому выходим из экрана сами, как пользователь мышью. Селектор — по чужим расширениям, сверить вживую.
const WATCH_CREDITS = '[data-uia="watch-credits-seamless-button"]';
const POST_PLAY_EXIT_MS = 300;

function leavePostPlay(): boolean {
	const button = document.querySelector<HTMLElement>(WATCH_CREDITS);
	if (button) {
		button.click();
		if (import.meta.env.DEV)
			console.info("[Words EX] финальный экран: нажата «Watch Credits»");
		return true;
	}
	if (import.meta.env.DEV) {
		const marks = [
			...document.querySelectorAll(
				'[data-uia*="seamless"], [data-uia*="post-play"], [data-uia*="postplay"]',
			),
		].map((el) => el.getAttribute("data-uia"));
		if (marks.length)
			console.info(
				`[Words EX] финальный экран без «Watch Credits»? data-uia: ${marks.join(", ")}`,
			);
	}
	return false;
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
		// Выключено (F2): TTML ловим молча (сайт от этого не меняется), но дорожку не трогаем.
		let on = false;
		let videoId: string | null = null;
		let files: CapturedFile[] = [];
		let wanted: TextTrack | null = null;
		let switched = false;
		// Дорожка пользователя до нашего переключения: при выключении возвращаем её.
		// Переживает смену серии — Netflix помнит выбор и на следующей.
		let before: TextTrack | null = null;
		// Что ушло контент-скрипту о текущем видео: повторяем на его `power: on`.
		let sent: NetflixMessage | null = null;
		// Когда дорожка этого видео ушла впервые: всё пойманное позже — уже не её файлы.
		let sentAt: number | null = null;
		const send = (msg: NetflixMessage) => {
			sent = msg;
			sentAt ??= Date.now();
			post(msg);
		};

		const capture = (url: string, text: string) => {
			if (!isCdnFile(url)) return;
			const head = sniffTtml(text);
			if (!head) return;
			files.push({ ...head, ttml: text, at: Date.now() });
			if (import.meta.env.DEV)
				console.info(
					`[Words EX] TTML пойман: ${head.lang} ${head.textType ?? "без CC"}, ${text.length} символов, /watch/${watchId()}`,
				);
			resolve();
		};

		// Выбираем дорожку по списку плеера и ждём её файл; если плеер качал другую — переключаем.
		const resolve = () => {
			if (!on || !videoId || sent) return;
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
				before ??= player.getTimedTextTrack?.() ?? null;
				player.setTimedTextTrack?.(target);
			}
		};

		// Выключили: если плеер всё ещё на нашей дорожке — возвращаем дорожку пользователя.
		const restore = () => {
			const player = netflixPlayer();
			const list = player?.getTimedTextTrackList?.();
			const current = player?.getTimedTextTrack?.();
			if (player && list && before && current) {
				const ours = pickTrack(list);
				const back = findSame(list, before);
				if (ours?.trackId === current.trackId && back)
					player.setTimedTextTrack?.(back);
			}
			before = null;
			switched = false;
			sent = null;
		};

		const reset = () => {
			// Первая загрузка: всё пойманное — этого видео.
			const carried = videoId === null ? files : carryOver(files, sentAt);
			videoId = watchId();
			files = carried;
			sentAt = null;
			if (import.meta.env.DEV)
				console.info(
					`[Words EX] новое видео ${videoId}: перенесено файлов ${carried.length}`,
				);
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

		let holdUntil = 0;
		onMessage((msg) => {
			if (msg.type === "power") {
				on = msg.on;
				// Контент-скрипт стартует позже MAIN: повторяем уже отправленное.
				if (!on) restore();
				else if (sent) post(sent);
				else resolve();
			} else if (msg.type === "cmd") {
				const player = netflixPlayer();
				if (!player) {
					// Без API ничего не делаем: video.currentTime роняет плеер (M7375).
					console.warn("[Words EX] нет API плеера Netflix, команда пропущена");
					return;
				}
				const run = () => {
					if (msg.op === "seek" && msg.ms !== undefined) player.seek(msg.ms);
					else if (msg.op === "play") player.play();
					else if (msg.op === "pause") player.pause();
				};
				// Из финального экрана выходим сами и даём Netflix вернуть плеер. Команды за это
				// время ждут вместе, чтобы play не обогнал перемотку.
				if (msg.op !== "pause" && leavePostPlay())
					holdUntil = Date.now() + POST_PLAY_EXIT_MS;
				const wait = holdUntil - Date.now();
				if (wait > 0) setTimeout(run, wait);
				else run();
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
