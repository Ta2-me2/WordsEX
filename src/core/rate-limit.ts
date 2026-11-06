import { sleep } from "./retry";

// Ограничитель запросов в минуту (05.11.2026): бесплатный Gemini — 15 запросов в минуту на модель,
// а пачки отвечают за 2–4 с и шли подряд без пауз (в AI Studio — 17 / 15). Запросы ждут своей
// очереди здесь, а не ловят 429.

const WINDOW_MS = 60_000;

export interface RateLimiter {
	/** Ждёт, пока в окне есть место, и занимает его. Отмена прерывает ожидание. */
	acquire(signal?: AbortSignal): Promise<void>;
}

/** Скользящее окно: не больше `max` запросов за `windowMs`. */
export function createRateLimiter(
	max: number,
	windowMs = WINDOW_MS,
	deps: {
		now?: () => number;
		sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
	} = {},
): RateLimiter {
	const now = deps.now ?? Date.now;
	const wait = deps.sleep ?? sleep;
	const sent: number[] = [];
	// Ожидающие встают в цепочку: место достаётся по порядку прихода.
	let queue: Promise<void> = Promise.resolve();
	return {
		acquire(signal) {
			const turn = queue.then(async () => {
				for (;;) {
					if (signal?.aborted) throw signal.reason;
					const t = now();
					while (sent.length && (sent[0] ?? 0) <= t - windowMs) sent.shift();
					if (sent.length < max) {
						sent.push(t);
						return;
					}
					await wait((sent[0] ?? t) + windowMs - t, signal);
				}
			});
			// Отменённый не держит очередь: его черёд пропускается без места в окне.
			queue = turn.catch(() => {});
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
