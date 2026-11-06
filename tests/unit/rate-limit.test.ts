import { describe, expect, it } from "vitest";
import { createRateLimiter } from "../../src/core/rate-limit";

/** Ручные часы: `sleep` двигает время сразу. */
function clock() {
	let t = 0;
	const slept: number[] = [];
	return {
		now: () => t,
		slept,
		advance: (ms: number) => {
			t += ms;
		},
		sleep: async (ms: number, signal?: AbortSignal) => {
			if (signal?.aborted) throw signal.reason;
			slept.push(ms);
			t += ms;
		},
	};
}

describe("createRateLimiter", () => {
	it("14 запросов — сразу, 15-й ждёт, пока первый выйдет из окна", async () => {
		const c = clock();
		const limiter = createRateLimiter(14, 60_000, { ...c, reserve: 0 });
		for (let i = 0; i < 14; i++) {
			await limiter.acquire();
			c.advance(1000);
		}
		expect(c.slept).toEqual([]);
		await limiter.acquire();
		// Первый ушёл в 0 мс, сейчас 14 с: ждать до 60 с.
		expect(c.slept).toEqual([46_000]);
		expect(c.now()).toBe(60_000);
	});

	it("окно скользит: через минуту место снова есть без ожидания", async () => {
		const c = clock();
		const limiter = createRateLimiter(2, 60_000, { ...c, reserve: 0 });
		await limiter.acquire();
		await limiter.acquire();
		c.advance(60_000);
		await limiter.acquire();
		expect(c.slept).toEqual([]);
	});

	it("срочные: вне очереди обычных и с запасом мест — обычные берут 11 из 14", async () => {
		const c = clock();
		const limiter = createRateLimiter(14, 60_000, c);
		for (let i = 0; i < 11; i++) await limiter.acquire();
		expect(c.slept).toEqual([]);
		// Обычный двенадцатый ждёт, срочные три проходят сразу.
		for (let i = 0; i < 3; i++) await limiter.acquire(undefined, true);
		expect(c.slept).toEqual([]);
		await limiter.acquire();
		expect(c.slept).toEqual([60_000]);
	});

	it("отмена в очереди — исключение, место не занято", async () => {
		const c = clock();
		let release = () => {};
		const limiter = createRateLimiter(1, 60_000, {
			now: c.now,
			// Ожидание не кончается само: отпускаем вручную.
			sleep: (ms, signal) =>
				new Promise<void>((resolve, reject) => {
					signal?.addEventListener("abort", () => reject(signal.reason));
					release = () => {
						c.advance(ms);
						resolve();
					};
				}),
		});
		await limiter.acquire();
		const controller = new AbortController();
		const waiting = limiter.acquire(controller.signal);
		const next = limiter.acquire();
		controller.abort(new Error("отмена"));
		await expect(waiting).rejects.toThrow("отмена");
		// Следующий в очереди ждёт своего окна и проходит.
		await Promise.resolve();
		await new Promise((r) => setTimeout(r, 0));
		release();
		await next;
		expect(c.now()).toBe(60_000);
	});
});
