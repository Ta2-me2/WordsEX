import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	classify,
	MAX_WAIT_MS,
	MINUTE_WAIT_MS,
	providerError,
	retryAfterOf,
	retryDelay,
	sleep,
	withRetry,
} from "../../src/core/retry";

beforeEach(() => {
	vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

const failure = (status?: number, more: object = {}) =>
	providerError(`ошибка ${status}`, { status, ...more });

describe("classify", () => {
	it.each([
		[failure(401), "bad-key"],
		[failure(429), "limit"],
		[failure(529), "limit"],
		[failure(500), "network"],
		[failure(503), "network"],
		[failure(408), "network"],
		[providerError("Connection error.", { network: true }), "network"],
		[providerError("фон отключился", { network: true }), "network"],
		[failure(400), "invalid"],
		[new Error("подготовка: невалидно"), "invalid"],
		[null, "invalid"],
	])("%s → %s", (error, trouble) => {
		expect(classify(error)).toBe(trouble);
	});
});

describe("retryAfterOf", () => {
	const headers = (h: Record<string, string>) => new Headers(h);

	it("секунды, миллисекунды, дата; нет заголовка — undefined", () => {
		expect(retryAfterOf(headers({ "retry-after": "12" }))).toBe(12_000);
		expect(retryAfterOf(headers({ "retry-after-ms": "250" }))).toBe(250);
		const now = Date.parse("2026-10-26T12:00:00Z");
		expect(
			retryAfterOf(
				headers({ "retry-after": "Mon, 26 Oct 2026 12:00:05 GMT" }),
				now,
			),
		).toBe(5000);
		expect(retryAfterOf(headers({}))).toBeUndefined();
		expect(retryAfterOf(undefined)).toBeUndefined();
		expect(retryAfterOf(headers({ "retry-after": "soon" }))).toBe(undefined);
	});
});

describe("retryDelay", () => {
	it("лимит: по Retry-After, без него 1 → 2 → 4 с; потолок 30 с", () => {
		expect(retryDelay("limit", 1, 5000)).toBe(5000);
		expect([1, 2, 3].map((n) => retryDelay("limit", n))).toEqual([
			1000, 2000, 4000,
		]);
		expect(retryDelay("limit", 1, 600_000)).toBe(MAX_WAIT_MS);
	});

	it("сеть: 1 → 2 с, Retry-After не смотрим", () => {
		expect(retryDelay("network", 1, 9000)).toBe(1000);
		expect(retryDelay("network", 2)).toBe(2000);
	});
});

// Запрос, который падает заданными ошибками, потом отвечает «ok».
function flaky(...errors: unknown[]) {
	let calls = 0;
	const request = async () => {
		const error = errors[calls++];
		if (error) throw error;
		return "ok";
	};
	return { request, calls: () => calls };
}

function waits() {
	const slept: number[] = [];
	return { slept, sleep: async (ms: number) => void slept.push(ms) };
}

describe("withRetry", () => {
	it("429 дважды — ждём по Retry-After и отвечаем", async () => {
		const { request, calls } = flaky(
			failure(429, { retryAfterMs: 3000 }),
			failure(429, { retryAfterMs: 1500 }),
		);
		const w = waits();
		expect(await withRetry(request, { sleep: w.sleep })).toBe("ok");
		expect(calls()).toBe(3);
		expect(w.slept).toEqual([3000, 1500]);
	});

	it("минутная квота — до 6 повторов, пауза до минуты", async () => {
		const minute = failure(429, { retryAfterMs: 45_000, quota: "minute" });
		const { request, calls } = flaky(...Array(6).fill(minute));
		const w = waits();
		expect(await withRetry(request, { sleep: w.sleep })).toBe("ok");
		expect(calls()).toBe(7);
		expect(w.slept).toEqual(Array(6).fill(45_000));
		expect(retryDelay("limit", 1, 90_000, "minute")).toBe(MINUTE_WAIT_MS);
	});

	it("перегрузка 503 и 529 — сразу исключение, без пауз", async () => {
		for (const status of [503, 529]) {
			const { request, calls } = flaky(failure(status));
			const w = waits();
			await expect(
				withRetry(request, { sleep: w.sleep }),
			).rejects.toMatchObject({
				status,
			});
			expect(calls()).toBe(1);
			expect(w.slept).toEqual([]);
		}
	});

	it("суточная квота — сразу исключение, без пауз", async () => {
		const { request, calls } = flaky(
			failure(429, { retryAfterMs: 5000, quota: "day" }),
		);
		const w = waits();
		await expect(withRetry(request, { sleep: w.sleep })).rejects.toMatchObject({
			quota: "day",
		});
		expect(calls()).toBe(1);
		expect(w.slept).toEqual([]);
	});

	it("429 без Retry-After — 1, 2, 4 с, после трёх повторов — исключение", async () => {
		const { request, calls } = flaky(...Array(5).fill(failure(429)));
		const w = waits();
		await expect(withRetry(request, { sleep: w.sleep })).rejects.toMatchObject({
			status: 429,
		});
		expect(calls()).toBe(4);
		expect(w.slept).toEqual([1000, 2000, 4000]);
	});

	it("обрыв сети — два повтора, 1 и 2 с", async () => {
		const offline = providerError("сеть", { network: true });
		const { request, calls } = flaky(offline, offline, offline);
		const w = waits();
		await expect(withRetry(request, { sleep: w.sleep })).rejects.toBe(offline);
		expect(calls()).toBe(3);
		expect(w.slept).toEqual([1000, 2000]);
	});

	it("сеть вернулась на повторе — ответ", async () => {
		const { request } = flaky(providerError("сеть", { network: true }));
		expect(await withRetry(request, waits())).toBe("ok");
	});

	it("401 и невалидный запрос — без повторов", async () => {
		for (const error of [failure(401), failure(400), new Error("мусор")]) {
			const { request, calls } = flaky(error);
			const w = waits();
			await expect(withRetry(request, { sleep: w.sleep })).rejects.toBe(error);
			expect(calls()).toBe(1);
			expect(w.slept).toEqual([]);
		}
	});

	it("quick — одна попытка, без пауз", async () => {
		const { request, calls } = flaky(failure(429));
		const w = waits();
		await expect(
			withRetry(request, { sleep: w.sleep, quick: true }),
		).rejects.toMatchObject({ status: 429 });
		expect(calls()).toBe(1);
		expect(w.slept).toEqual([]);
	});

	it("сети нет (navigator.onLine) — сразу исключение, не ждём", async () => {
		const { request, calls } = flaky(providerError("сеть", { network: true }));
		const w = waits();
		await expect(
			withRetry(request, { sleep: w.sleep, online: () => false }),
		).rejects.toMatchObject({ network: true });
		expect(calls()).toBe(1);
		expect(w.slept).toEqual([]);
	});

	it("отмена посреди паузы — исключение, больше не спрашиваем", async () => {
		vi.useFakeTimers();
		const abort = new AbortController();
		const { request, calls } = flaky(failure(429), failure(429));
		const pending = withRetry(request, { signal: abort.signal });
		const result = pending.catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(500);
		abort.abort(new Error("отмена"));
		expect(await result).toMatchObject({ message: "отмена" });
		await vi.advanceTimersByTimeAsync(10_000);
		expect(calls()).toBe(1);
	});
});

describe("sleep", () => {
	it("ждёт и снимает слушатель отмены", async () => {
		vi.useFakeTimers();
		const abort = new AbortController();
		let done = false;
		void sleep(1000, abort.signal).then(() => {
			done = true;
		});
		await vi.advanceTimersByTimeAsync(999);
		expect(done).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(done).toBe(true);
	});
});
