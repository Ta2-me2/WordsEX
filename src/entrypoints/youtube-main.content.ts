import { defineContentScript } from "#imports";
import { askCache, BRIDGE } from "../adapters/platforms/bridge";
import { isAdShowing, whenNoAd } from "../adapters/platforms/youtube/ads";
import { playingAudioLang } from "../adapters/platforms/youtube/audio";
import {
	type Captions,
	captionsOf,
	type PlayerResponse,
	videoLangOf,
} from "../adapters/platforms/youtube/captions";
import { hasJson3Text } from "../adapters/platforms/youtube/json3";
import { youtubeMeta } from "../adapters/platforms/youtube/meta";
import type { BridgeMessage } from "../adapters/platforms/youtube/source";
import {
	type CaptionTrack,
	json3Url,
	type LangPrefs,
	pickYoutubeTrack,
	youtubeTrackId,
} from "../adapters/platforms/youtube/tracks";
import {
	FALLBACK_CLIENT_VERSION,
	TRANSCRIPT_URL,
	transcriptParams,
	transcriptRequest,
	transcriptToJson3,
} from "../adapters/platforms/youtube/transcript";
import { youtubeVideoId } from "../adapters/platforms/youtube/watch-id";

interface YtPlayer extends HTMLElement {
	getPlayerResponse?: () => PlayerResponse;
	toggleSubtitles?: () => void;
	/** Звучащая озвучка: объект внутренний, разбирает `playingAudioLang`. */
	getAudioTrack?: () => unknown;
}

const POT_WAIT_MS = 5000;
// После SPA-перехода плеер отдаёт ответ прежнего видео ещё до 0,4 с (живая проверка 30.11.2026).
const CAPTIONS_POLL_MS = 250;
const CAPTIONS_WAIT_MS = 15_000;
// Смена озвучки посреди видео (п. 264): событий плеер не даёт, читаем `getAudioTrack()`.
const AUDIO_POLL_MS = 1000;

// MAIN world на document_start: ловим `pot` из запроса самого плеера к timedtext (F1).
export default defineContentScript({
	matches: ["*://*.youtube.com/*"],
	world: "MAIN",
	runAt: "document_start",
	main() {
		let pot: string | null = null;
		let potWaiters: (() => void)[] = [];
		// Видео, чья дорожка не скачалась без pot (Я10a, Н4): плеер прислал свой запрос позже
		// `POT_WAIT_MS` — грузим заново, один раз на видео.
		let potLate: string | null = null;
		// Видео, для которого pot уже дождались позже: второй раз не перезагружаем.
		let potRetried: string | null = null;
		let reloadLate = () => {};

		const noteUrl = (raw: string) => {
			if (!raw.includes("/api/timedtext")) return;
			const found = new URL(raw, location.href).searchParams.get("pot");
			if (!found) return;
			pot = found;
			for (const wake of potWaiters) wake();
			potWaiters = [];
			if (potLate) reloadLate();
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

		// Изучаемые языки и выбор в панели (F17) приходят от контент-скрипта: без них дорожку не выбрать.
		let prefs: { videoId: string; prefs: LangPrefs } | null = null;
		const prefsWaiters: (() => void)[] = [];
		const prefsFor = (videoId: string) =>
			new Promise<LangPrefs>((resolve) => {
				const check = () => {
					if (prefs?.videoId === videoId) resolve(prefs.prefs);
					else prefsWaiters.push(check);
				};
				check();
			});
		const playing = (player: YtPlayer) => {
			try {
				return playingAudioLang(player.getAudioTrack?.());
			} catch {
				return null;
			}
		};
		/** Дорожка по языку: панель → звук (или название, Н6) среди изучаемых → люди → ASR. */
		const choose = (
			player: YtPlayer,
			response: PlayerResponse,
			langs: LangPrefs,
		) =>
			pickYoutubeTrack(
				response.captions?.playerCaptionsTracklistRenderer?.captionTracks,
				videoLangOf(response, playing(player)),
				langs,
			).track;
		// Какую дорожку выбрала последняя загрузка и для какого видео: сменилась озвучка или язык —
		// грузим заново. Пока загрузка не выбрала (реклама, ждём настроек) — `null`, опрос молчит.
		let loaded: { videoId: string; trackId: string | null } | null = null;

		// Выключено (F2): ни трюка с CC, ни загрузки субтитров.
		let on = false;
		let generation = 0;
		const load = async () => {
			const mine = ++generation;
			loaded = null;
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
			const langs = await prefsFor(videoId);
			if (mine !== generation) return;
			const track = choose(player, response, langs);
			loaded = { videoId, trackId: track ? youtubeTrackId(track) : null };
			if (!track) return post({ source: BRIDGE, type: "no-track", videoId });
			const trackId = youtubeTrackId(track);
			// Дорожка в кэше — ни трюка с CC, ни запроса json3: её отдаст контент-скрипт.
			if (
				(await askCache(videoId, trackId, meta.durationMs)) ||
				mine !== generation
			)
				return;
			await waitForPot(player);
			const usedPot = pot !== null;
			let json = await viaTimedtext(track);
			if (!json && mine === generation) {
				console.warn("[Words EX] timedtext пуст — запасной путь: транскрипт");
				json = await viaTranscript(videoId, track.kind === "asr");
				if (json) console.info("[Words EX] субтитры из транскрипта");
			}
			if (mine !== generation) return;
			if (json) post({ source: BRIDGE, type: "track", videoId, trackId, json });
			else {
				post({ source: BRIDGE, type: "no-track", videoId, reason: "broken" });
				if (!usedPot && potRetried !== videoId) potLate = videoId;
			}
		};
		reloadLate = () => {
			const videoId = potLate;
			potLate = null;
			if (!on || !videoId || youtubeVideoId(location.href) !== videoId) return;
			potRetried = videoId;
			console.info("[Words EX] pot пришёл позже — грузим дорожку заново");
			void load();
		};

		// Кнопка Practice (F16) и строка «Язык видео» (F17): какая дорожка и на каком языке.
		// Только чтение — и на выключенном EX.
		let captionsRun = 0;
		let lastCaptions = "";
		const captionsNow = (): Captions | null => {
			const id = youtubeVideoId(location.href);
			if (id === null) return null;
			const player = document.getElementById("movie_player") as YtPlayer | null;
			if (!player) return null;
			return captionsOf(
				player.getPlayerResponse?.(),
				id,
				playing(player),
				...(prefs?.videoId === id ? [prefs.prefs] : []),
			);
		};
		const postCaptions = (captions: Captions) => {
			lastCaptions = JSON.stringify(captions);
			post({ source: BRIDGE, type: "captions", ...captions });
		};
		const sendCaptions = () => {
			const mine = ++captionsRun;
			const until = Date.now() + CAPTIONS_WAIT_MS;
			const check = () => {
				if (mine !== captionsRun) return;
				const captions = captionsNow();
				if (captions) postCaptions(captions);
				else if (Date.now() < until) setTimeout(check, CAPTIONS_POLL_MS);
			};
			check();
		};
		// Озвучку сменили посреди видео (п. 264): язык и дорожка выбираются заново.
		setInterval(() => {
			const captions = captionsNow();
			if (!captions) return;
			if (JSON.stringify(captions) !== lastCaptions) postCaptions(captions);
			if (!on || loaded?.videoId !== captions.videoId) return;
			if (prefs?.videoId !== captions.videoId) return;
			const player = document.getElementById("movie_player") as YtPlayer | null;
			const response = player?.getPlayerResponse?.();
			if (!player || !response || isAdShowing(player)) return;
			const track = choose(player, response, prefs.prefs);
			if ((track ? youtubeTrackId(track) : null) !== loaded.trackId)
				void load();
		}, AUDIO_POLL_MS);

		document.addEventListener("yt-navigate-finish", (event) => {
			lastNav = (event as CustomEvent).detail ?? null;
			sendCaptions();
			if (on) void load();
		});
		window.addEventListener("message", (event) => {
			const msg = event.data as BridgeMessage | undefined;
			if (event.source !== window || msg?.source !== BRIDGE) return;
			if (msg.type === "captions-ask") return sendCaptions();
			if (msg.type === "langs") {
				const before = prefs ? JSON.stringify(prefs) : "";
				prefs = {
					videoId: msg.videoId,
					prefs: { learning: msg.learning, chosen: msg.chosen },
				};
				for (const wake of prefsWaiters.splice(0)) wake();
				// Язык сменили в панели или в настройках — дорожка выбирается заново.
				if (before !== JSON.stringify(prefs)) {
					sendCaptions();
					if (before && on) void load();
				}
				return;
			}
			if (msg.type !== "power") return;
			on = msg.on;
			// Включили — загружаем; выключили — отменяем загрузку, если она идёт.
			if (on) void load();
			else generation++;
		});
		console.info("[Words EX] youtube.main");
	},
});
