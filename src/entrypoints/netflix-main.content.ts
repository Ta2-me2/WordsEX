import { defineContentScript } from "#imports";
import { askCache, BRIDGE } from "../adapters/platforms/bridge";
import {
	type NetflixMessage,
	onMessage,
	post,
} from "../adapters/platforms/netflix/bridge";
import {
	mergeBlocks,
	netflixMeta,
	parsePlayerMeta,
	parseTitleBlock,
	TITLE_BLOCK,
} from "../adapters/platforms/netflix/meta";
import { createMetaRecon } from "../adapters/platforms/netflix/recon";
import {
	type AudioTrack,
	audioLang,
	fileMatches,
	findSame,
	keepOnReset,
	netflixTrackId,
	originalLang,
	pickNetflixTrack,
	type TextTrack,
} from "../adapters/platforms/netflix/tracks";
import { sniffTtml, ttmlEndMs } from "../core/formats/ttml";
import type { LangPrefs } from "../core/track-pick";
import { coversVideo } from "../core/video";

interface NetflixPlayer {
	seek(ms: number): void;
	play(): void;
	pause(): void;
	getCurrentTime?(): number;
	getTimedTextTrackList?(): TextTrack[];
	getTimedTextTrack?(): TextTrack | null;
	setTimedTextTrack?(track: TextTrack): unknown;
	/** Звучащая озвучка и список озвучек (спайк Я0a): `bcp47`, `isNative`. */
	getAudioTrack?(): AudioTrack | null;
	getAudioTrackList?(): AudioTrack[];
}

interface CapturedFile {
	lang: string | null;
	textType: string | null;
	ttml: string;
	at: number;
	watch: string | null;
	/** Конец последней реплики: файл трейлера кончается в первые минуты. */
	endMs: number;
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

// Метаданные видео в состоянии плеера (разведка 5a): `videoMetadata[videoId]`.
function playerMetadata(id: string): unknown {
	try {
		const state = (
			window as unknown as {
				netflix?: {
					appContext?: {
						state?: { playerApp?: { getState?: () => unknown } };
					};
				};
			}
		).netflix?.appContext?.state?.playerApp?.getState?.() as
			| { videoPlayer?: { videoMetadata?: Record<string, unknown> } }
			| undefined;
		return state?.videoPlayer?.videoMetadata?.[id] ?? null;
	} catch {
		return null;
	}
}

// Длительность с `<video>` серии: он лежит в div с её id (разметка 3a). Не знаем — 0.
function durationMs(id: string): number {
	const video =
		document.getElementById(id)?.querySelector("video") ??
		document.querySelector(".watch-video video");
	const seconds = video?.duration ?? Number.NaN;
	return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
}

// Пока длительность неизвестна, файл не отдаём: нечем отличить субтитры трейлера.
// Предохранитель — если она так и не появилась.
const DURATION_WAIT_MS = 10_000;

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
		// Кэш (DECISIONS п. 45): `null` — ещё не спрашивали. На попадание дорожку отдаёт контент-скрипт,
		// а мы не переключаем дорожку плеера. `epoch` отсекает ответ по прошлому видео или до выключения.
		let cached: boolean | null = null;
		let asking = false;
		let epoch = 0;
		// Метаданные (SPEC §5): что ушло контент-скрипту и текст блока названия прошлой серии —
		// при автопереходе панель какое-то время показывает ещё её.
		let metaSent = "";
		let staleBlock: string | null = null;
		let waitDurationUntil = Date.now() + DURATION_WAIT_MS;
		const noteMeta = () => {
			if (!on || !videoId) return;
			const el = document.querySelector(TITLE_BLOCK);
			const text = el?.textContent ?? null;
			if (text !== staleBlock) staleBlock = null;
			const dom = staleBlock === null ? parseTitleBlock(el) : null;
			const meta = netflixMeta(
				videoId,
				mergeBlocks(parsePlayerMeta(playerMetadata(videoId)), dom),
				durationMs(videoId),
			);
			const json = JSON.stringify(meta);
			if (json === metaSent) return;
			metaSent = json;
			post({ source: BRIDGE, type: "video", meta });
		};

		const capture = (url: string, text: string) => {
			if (!isCdnFile(url)) return;
			const head = sniffTtml(text);
			if (!head) return;
			files.push({
				...head,
				ttml: text,
				at: Date.now(),
				watch: watchId(),
				endMs: ttmlEndMs(text),
			});
			if (import.meta.env.DEV)
				console.info(
					`[Words EX] TTML пойман: ${head.lang} ${head.textType ?? "без CC"}, ${text.length} символов, /watch/${watchId()}`,
				);
			resolve();
		};

		// Изучаемые языки и выбор в панели (F17, Я2b) от контент-скрипта: без них дорожку не выбрать.
		let prefs: { videoId: string; prefs: LangPrefs } | null = null;
		// `trackId` выбранной дорожки (`null` — дорожки нет); `undefined` — ещё не выбирали.
		let picked: string | null | undefined;
		const safe = <T>(read: () => T): T | null => {
			try {
				return read();
			} catch {
				return null;
			}
		};
		/** Дорожка по языку: панель → озвучка среди изучаемых → без CC → CC. */
		const choose = (player: NetflixPlayer) => {
			const list = safe(() => player.getTimedTextTrackList?.());
			if (!videoId || !list?.length || prefs?.videoId !== videoId) return null;
			const speech = audioLang(safe(() => player.getAudioTrack?.()));
			const original = originalLang(safe(() => player.getAudioTrackList?.()));
			return {
				pick: pickNetflixTrack(list, speech, prefs.prefs),
				speech,
				original,
			};
		};
		// Язык видео для панели — и на выключенном EX: только чтение плеера.
		let langSent = "";
		const postLang = (choice: NonNullable<ReturnType<typeof choose>>) => {
			if (!videoId) return;
			const msg: NetflixMessage = {
				source: BRIDGE,
				type: "lang",
				videoId,
				lang: choice.pick.lang,
				options: choice.pick.options,
				reason: choice.pick.reason,
				speech: choice.speech,
				original: choice.original,
			};
			const json = JSON.stringify(msg);
			if (json === langSent) return;
			langSent = json;
			post(msg);
		};
		// Сменили озвучку или язык в панели (п. 264): выбираем дорожку заново, прошлую забываем.
		const recheck = () => {
			const player = netflixPlayer();
			const choice = player && choose(player);
			if (!choice) return;
			postLang(choice);
			if (!on || picked === undefined) return;
			if ((choice.pick.track?.trackId ?? null) === picked) return;
			if (import.meta.env.DEV)
				console.info(
					`[Words EX] язык видео сменился: ${choice.pick.lang ?? "нет дорожки"} (${choice.pick.reason})`,
				);
			wanted = null;
			picked = undefined;
			switched = false;
			sent = null;
			sentAt = null;
			cached = null;
			asking = false;
			epoch++;
			metaSent = "";
			post({ source: BRIDGE, type: "reset" });
			resolve();
		};

		// Выбираем дорожку по списку плеера и ждём её файл; если плеер качал другую — переключаем.
		const resolve = () => {
			if (!on || !videoId || sent || asking) return;
			const player = netflixPlayer();
			if (!player) return;
			if (picked === undefined) {
				const choice = choose(player);
				if (!choice) return;
				postLang(choice);
				wanted = choice.pick.track;
				picked = wanted?.trackId ?? null;
			}
			if (!wanted) {
				send({ source: BRIDGE, type: "no-track", videoId });
				return;
			}
			const target = wanted;
			const trackId = netflixTrackId(target);
			// Длительность нужна и кэшу, и файлам: по ней узнаём субтитры трейлера (п. 49).
			const duration = durationMs(videoId);
			if (!duration && Date.now() < waitDurationUntil) return;
			if (cached === null) {
				asking = true;
				const mine = epoch;
				const id = videoId;
				void askCache(id, trackId, duration).then((hit) => {
					if (mine !== epoch) return;
					asking = false;
					cached = hit;
					if (!hit) return resolve();
					// Повтор на `power: on` — снова `want`: контент-скрипт отдаст дорожку из кэша.
					sent = {
						source: BRIDGE,
						type: "want",
						videoId: id,
						trackId,
						durationMs: duration,
					};
					sentAt ??= Date.now();
				});
				return;
			}
			const file = files.find(
				(f) => fileMatches(target, f) && coversVideo(f.endMs, duration),
			);
			if (file) {
				send({
					source: BRIDGE,
					type: "track",
					videoId,
					trackId,
					ttml: file.ttml,
				});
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
				const ours = wanted ?? choose(player)?.pick.track;
				const back = findSame(list, before);
				if (ours?.trackId === current.trackId && back)
					player.setTimedTextTrack?.(back);
			}
			// Пока выключено, язык могли сменить: включат — выбираем заново.
			wanted = null;
			picked = undefined;
			before = null;
			switched = false;
			sent = null;
			cached = null;
			asking = false;
			epoch++;
			metaSent = "";
		};

		const reset = () => {
			// Каталог и первая загрузка — без прошлого видео: остаются только файлы нового адреса.
			const first = videoId === null;
			const carried = keepOnReset(files, videoId, watchId(), sentAt);
			videoId = watchId();
			files = carried;
			sentAt = null;
			waitDurationUntil = Date.now() + DURATION_WAIT_MS;
			if (import.meta.env.DEV)
				console.info(
					`[Words EX] новое видео ${videoId}: перенесено файлов ${carried.length}`,
				);
			wanted = null;
			picked = undefined;
			langSent = "";
			switched = false;
			sent = null;
			cached = null;
			asking = false;
			epoch++;
			metaSent = "";
			staleBlock = first
				? null
				: (document.querySelector(TITLE_BLOCK)?.textContent ?? null);
			post({ source: BRIDGE, type: "reset" });
		};

		const recon = import.meta.env.DEV ? createMetaRecon(() => videoId) : null;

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
			else if (recon)
				void result
					.then((res) => res.clone().text())
					.then((text) => recon.note(url, text))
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
			else if (recon)
				this.addEventListener("loadend", () => {
					try {
						if (typeof this.response === "string")
							recon.note(href, this.response);
					} catch {}
				});
			return nativeOpen.call(this, method, url, ...(rest as [boolean]));
		} as typeof XMLHttpRequest.prototype.open;

		let holdUntil = 0;
		onMessage((msg) => {
			if (msg.type === "langs") {
				prefs = {
					videoId: msg.videoId,
					prefs: { learning: msg.learning, chosen: msg.chosen },
				};
				recheck();
				resolve();
			} else if (msg.type === "power") {
				on = msg.on;
				// Контент-скрипт стартует позже MAIN: повторяем уже отправленное.
				if (!on) restore();
				else if (sent) post(sent);
				else resolve();
				noteMeta();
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
			else {
				recheck();
				resolve();
			}
			noteMeta();
		}, POLL_MS);
		console.info("[Words EX] netflix.main");
	},
});
