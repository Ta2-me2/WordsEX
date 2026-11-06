// Повторы запросов к облачному провайдеру (F4 «Лимит», этап 9). Одни на всех провайдеров:
// адаптер только кладёт в ошибку то, что знает о сбое, остальное решает ядро.

/** Что адаптер знает о сбое запроса: HTTP-код, `Retry-After`, обрыв связи. */
export interface ProviderFailure {
	status?: number;
	retryAfterMs?: number;
	network?: boolean;
	/** Какой лимит кончился: минутный пройдёт сам, суточный — до завтра. */
	quota?: "minute" | "day";
}

/** Поля сбоя из ошибки: то, что переживает и порт в фон, и `Object.assign`. */
export function failureOf(error: unknown): ProviderFailure {
	const e = (error ?? {}) as Record<string, unknown>;
	const failure: ProviderFailure = {};
	if (typeof e.status === "number") failure.status = e.status;
	if (typeof e.retryAfterMs === "number") failure.retryAfterMs = e.retryAfterMs;
	if (e.network === true) failure.network = true;
	if (e.quota === "minute" || e.quota === "day") failure.quota = e.quota;
	return failure;
}

/** Ошибка с полями сбоя: адаптер бросает её, ядро читает `failureOf`. */
export const providerError = (message: string, failure: ProviderFailure) =>
	Object.assign(new Error(message), failure);

/**
 * `retry-after-ms` или `Retry-After` (секунды или дата) из ответа API. Страница расширения
 * видит заголовок, только если API открыл его через CORS; нет — пауза по степени двойки.
 */
export function retryAfterOf(
	headers: { get(name: string): string | null } | undefined,
	now = Date.now(),
): number | undefined {
	const ms = Number(headers?.get("retry-after-ms") ?? Number.NaN);
	if (Number.isFinite(ms) && ms >= 0) return ms;
	const value = headers?.get("retry-after");
	if (!value) return undefined;
	const seconds = Number(value);
	if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
	const date = Date.parse(value);
	return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

/**
 * Что за сбой: ключ отвергнут; лимит (429, перегрузка 529); сеть (обрыв связи, 408, 5xx);
 * прочее — запрос не годится, повтор не поможет.
 */
export type Trouble = "bad-key" | "limit" | "network" | "invalid";

export function classify(error: unknown): Trouble {
	const { status, network } = failureOf(error);
	if (status === 401) return "bad-key";
	if (status === 429 || status === 529) return "limit";
	if (network || status === 408 || (status !== undefined && status >= 500))
		return "network";
	return "invalid";
}

// Лимит: до 3 повторов, пауза по `Retry-After` или 1 → 2 → 4 с. Сеть: 2 повтора, 1 → 2 с.
// Минутная квота (бесплатный Gemini) кончается и возвращается за минуту: до 6 повторов с паузой
// до минуты, чтобы дорожка не уходила на Chrome. Суточная — без повторов.
const RETRIES = { limit: 3, network: 2 } as const;
const MINUTE_RETRIES = 6;
// Перегрузка модели (503 «high demand» у Gemini, 529 у Anthropic) — без повторов: строки сразу
// переводит Chrome, а облако пробует снова фоновый повтор дорожки (`createTranslation`).

/** Модель перегружена: ждать её здесь незачем. */
export const isOverload = (status?: number) => status === 503 || status === 529;
const BASE_MS = 1000;
export const MAX_WAIT_MS = 30_000;
export const MINUTE_WAIT_MS = 60_000;

/** Пауза перед повтором `n` (с 1). */
export function retryDelay(
	trouble: "limit" | "network",
	n: number,
	retryAfterMs?: number,
	quota?: "minute" | "day",
): number {
	const wait =
		trouble === "limit" && retryAfterMs !== undefined
			? retryAfterMs
			: BASE_MS * 2 ** (n - 1);
	return Math.min(wait, quota === "minute" ? MINUTE_WAIT_MS : MAX_WAIT_MS);
}

/** Пауза, которую прерывает отмена. */
export const sleep = (ms: number, signal?: AbortSignal) =>
	new Promise<void>((resolve, reject) => {
		if (signal?.aborted) return reject(signal.reason);
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", stop);
			resolve();
		}, ms);
		const stop = () => {
			clearTimeout(timer);
			reject(signal?.reason);
		};
		signal?.addEventListener("abort", stop, { once: true });
	});

export interface RetryOptions {
	signal?: AbortSignal;
	/** Без повторов: провайдер уже подводил на этой дорожке — сразу отдаём запасному. */
	quick?: boolean;
	/** Есть ли сеть (`navigator.onLine`); нет — ждать нечего. */
	online?: () => boolean;
	sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** Запрос с повторами при лимите и сбое сети; остальное и исчерпанные повторы — исключение. */
export async function withRetry<T>(
	request: () => Promise<T>,
	options: RetryOptions = {},
): Promise<T> {
	const wait = options.sleep ?? sleep;
	const tries = { limit: 0, network: 0 };
	for (;;) {
		try {
			return await request();
		} catch (error) {
			if (options.signal?.aborted) throw error;
			const trouble = classify(error);
			if (trouble !== "limit" && trouble !== "network") throw error;
			if (options.quick || options.online?.() === false) throw error;
			const { retryAfterMs, quota, status } = failureOf(error);
			if (trouble === "limit" && quota === "day") throw error;
			if (isOverload(status)) throw error;
			const n = ++tries[trouble];
			const most =
				trouble === "limit" && quota === "minute"
					? MINUTE_RETRIES
					: RETRIES[trouble];
			if (n > most) throw error;
			const ms = retryDelay(trouble, n, retryAfterMs, quota);
			console.info(
				`[Words EX] ${trouble === "limit" ? "лимит" : "сбой сети"}, повтор ${n} через ${ms} мс`,
			);
			await wait(ms, options.signal);
		}
	}
}
