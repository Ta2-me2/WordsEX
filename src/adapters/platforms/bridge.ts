import type { VideoMeta } from "../../core/video";

// Мост MAIN ↔ ISOLATED через window.postMessage (DECISIONS п. 19). Общие сообщения всех платформ.
export const BRIDGE = "words-ex";

// `power` шлёт контент-скрипт: при старте и по кнопке в плеере. Выключенный MAIN сайт не трогает,
// `on: true` — ещё и «пришли дорожку»: контент-скрипт стартует позже MAIN (DECISIONS п. 31).
// Кэш (DECISIONS п. 45): MAIN спрашивает `want` перед загрузкой, ISOLATED отвечает `have`.
// На попадание дорожку отдаёт сам ISOLATED, MAIN ничего не качает.
export type CommonMessage =
	| { source: typeof BRIDGE; type: "power"; on: boolean }
	| { source: typeof BRIDGE; type: "reset" }
	| {
			source: typeof BRIDGE;
			type: "no-track";
			videoId: string;
			/** Дорожка есть, но не скачалась ни одним путём (F1). */
			reason?: "broken";
	  }
	| { source: typeof BRIDGE; type: "video"; meta: VideoMeta }
	| {
			source: typeof BRIDGE;
			type: "want";
			videoId: string;
			trackId: string;
			/** Дорожка из кэша, не покрывающая видео, — промах (DECISIONS п. 49). 0 — неизвестна. */
			durationMs: number;
	  }
	| {
			source: typeof BRIDGE;
			type: "have";
			videoId: string;
			trackId: string;
			hit: boolean;
	  };

/** Скачанная дорожка: у каждой платформы своё тело (`json` у YouTube, `ttml` у Netflix). */
export type TrackMessage<Body> = {
	source: typeof BRIDGE;
	type: "track";
	videoId: string;
	trackId: string;
} & Body;

export function postBridge<M extends { source: typeof BRIDGE; type: string }>(
	msg: M,
) {
	window.postMessage(msg, "*");
}

export function onBridge<M extends { source: typeof BRIDGE; type: string }>(
	cb: (msg: M) => void,
) {
	window.addEventListener("message", (event) => {
		if (event.source !== window) return;
		const msg = event.data as M | undefined;
		if (msg?.source === BRIDGE) cb(msg);
	});
}

const ASK_TIMEOUT_MS = 1000;

/** MAIN: есть ли дорожка в кэше. Нет ответа за 1 с (фон спит или сломан) — считаем промахом. */
export function askCache(
	videoId: string,
	trackId: string,
	durationMs: number,
): Promise<boolean> {
	return new Promise((resolve) => {
		const onHave = (event: MessageEvent) => {
			const msg = event.data as CommonMessage | undefined;
			if (
				event.source !== window ||
				msg?.source !== BRIDGE ||
				msg.type !== "have" ||
				msg.videoId !== videoId ||
				msg.trackId !== trackId
			)
				return;
			done(msg.hit);
		};
		const timer = setTimeout(() => done(false), ASK_TIMEOUT_MS);
		const done = (hit: boolean) => {
			clearTimeout(timer);
			window.removeEventListener("message", onHave);
			resolve(hit);
		};
		window.addEventListener("message", onHave);
		postBridge({ source: BRIDGE, type: "want", videoId, trackId, durationMs });
	});
}
