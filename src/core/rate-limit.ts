import { sleep } from "./retry";

// Ограничитель запросов в минуту (05.11.2026): бесплатный Gemini — 15 запросов в минуту на модель,
// а пачки отвечают за 2–4 с и шли подряд без пауз (в AI Studio — 17 / 15). Запросы ждут своей
// очереди здесь, а не ловят 429.

const WINDOW_MS = 60_000;

export interface RateLimiter {
	/**
	 * Ждёт, пока в окне есть место, и занимает его. Отмена прерывает ожидание. `urgent` — запрос,
	 * которого ждёт человек (попап): своя очередь, не за пачками, и запас мест только для него.
	 */
	acquire(signal?: AbortSignal, urgent?: boolean): Promise<void>;
}

// Запас мест в окне для срочных (27c, 06.11.2026): пока переводится серия, «Объясни» отвечает сразу.
const URGENT_RESERVE = 3;

/** Скользящее окно: не больше `max` запросов за `windowMs`; обычным — на `reserve` меньше. */
export function createRateLimiter(
	max: number,
	windowMs = WINDOW_MS,
	deps: {
		now?: () => number;
		sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
		reserve?: number;
	} = {},
): RateLimiter {
	const now = deps.now ?? Date.now;
	const wait = deps.sleep ?? sleep;
	const reserve = Math.min(deps.reserve ?? URGENT_RESERVE, max - 1);
	const sent: number[] = [];
	// Ожидающие встают в цепочку: место достаётся по порядку прихода. У срочных — своя цепочка.
	const queues = { normal: Promise.resolve(), urgent: Promise.resolve() };
	return {
		acquire(signal, urgent = false) {
			const lane = urgent ? "urgent" : "normal";
			const limit = urgent ? max : max - reserve;
			const turn = queues[lane].then(async () => {
				for (;;) {
					if (signal?.aborted) throw signal.reason;
					const t = now();
					while (sent.length && (sent[0] ?? 0) <= t - windowMs) sent.shift();
					if (sent.length < limit) {
						sent.push(t);
						return;
					}
					// Освободится место, когда из окна выйдет столько старых, сколько лишних сейчас.
					const freeAt = sent[sent.length - limit] ?? t;
					await wait(freeAt + windowMs - t, signal);
				}
			});
			// Отменённый не держит очередь: его черёд пропускается без места в окне.
			queues[lane] = turn.catch(() => {});
			if (!signal) return turn;
			return new Promise<void>((resolve, reject) => {
				const stop = () => reject(signal.reason);
				if (signal.aborted) return stop();
				signal.addEventListener("abort", stop, { once: true });
				turn.then(resolve, reject).finally(() => {
					signal.removeEventListener("abort", stop);
				});
			});
		},
	};
}

const limiters = new Map<string, RateLimiter>();

/** Один ограничитель на ключ (модель) на весь service worker: квоту делят все вкладки. */
export function sharedLimiter(key: string, max: number): RateLimiter {
	let limiter = limiters.get(key);
	if (!limiter) {
		limiter = createRateLimiter(max);
		limiters.set(key, limiter);
	}
	return limiter;
}
