import { describe, expect, it, vi } from "vitest";
import type { TimeItem } from "../../src/adapters/words/native-bridge";
import {
	addTime,
	createTimeSync,
	MAX_ITEMS,
	PAUSE_MS,
	type TimeStore,
} from "../../src/adapters/words/study-time";
import type { BridgeResult } from "../../src/core/ports";

// Время Practice для Words (М10): суммы по дням под замком и `time.put` суммой дня.

const TIME = ["time"];
const at = (day: number, hour = 12) => new Date(2026, 11, day, hour).getTime();
const one = (day: string, ms: number, nativeCode = "ru") => ({
	learningCode: "en",
	nativeCode,
	day,
	ms,
});

/** Хранилище с настоящим замком: две «вкладки» не теряют прибавку друг друга. */
function memory(initial?: unknown) {
	let value = initial;
	let chain: Promise<unknown> = Promise.resolve();
	const store: TimeStore = {
		read: async () => {
			await Promise.resolve();
			return structuredClone(value);
		},
		write: async (next) => {
			await Promise.resolve();
			value = structuredClone(next);
		},
		lock: (job) => {
			const run = chain.then(job, job);
			chain = run.catch(() => {});
			return run;
		},
	};
	return { store, value: () => value as Record<string, unknown> | undefined };
}

type Put = (
	device: string,
	items: TimeItem[],
) => Promise<BridgeResult<{ queued: string }>>;
const queued: Put = async () => ({
	ok: true,
	value: { queued: "1-x.wordstime" },
});

function setup(initial?: unknown, put: Put = queued) {
	const mem = memory(initial);
	let now = at(2);
	const sent = vi.fn(put);
	const logs: string[] = [];
	const sync = createTimeSync({
		store: mem.store,
		put: sent,
		now: () => now,
		log: (m) => void logs.push(m),
	});
	const add = (time: unknown) =>
		addTime(
			mem.store,
			time,
			() => "device-1",
			() => now,
		);
	return {
		...mem,
		sync,
		sent,
		logs,
		add,
		later: (ms: number) => {
			now += ms;
		},
		setNow: (to: number) => {
			now = to;
		},
	};
}

describe("addTime", () => {
	it("сумма по дню и паре языков; device — один раз", async () => {
		const s = setup();
		await s.add(one("2026-12-02", 1500));
		await s.add(one("2026-12-02", 500));
		await s.add(one("2026-12-02", 700, "en"));
		await s.add(one("2026-12-03", 100));
		expect(s.value()).toEqual({
			device: "device-1",
			days: [
				one("2026-12-02", 2000),
				one("2026-12-02", 700, "en"),
				one("2026-12-03", 100),
			],
		});
	});

	it("две вкладки разом — ни одна прибавка не пропала", async () => {
		const s = setup();
		await Promise.all(
			Array.from({ length: 20 }, () => s.add(one("2026-12-02", 100))),
		);
		expect(s.value()?.days).toEqual([one("2026-12-02", 2000)]);
	});

	it("не по форме — ошибка, хранилище не тронуто", async () => {
		const s = setup();
		for (const bad of [
			null,
			one("2026-02-30", 1),
			one("2026-2-2", 1),
			one("2026-12-02", -1),
			one("2026-12-02", Number.NaN),
			{ ...one("2026-12-02", 1), nativeCode: "" },
		])
			await expect(s.add(bad)).rejects.toThrow();
		expect(s.value()).toBeUndefined();
	});

	it("испорченное хранилище — негодные дни отброшены, годные целы", async () => {
		const s = setup({
			device: "d",
			days: [one("2026-12-01", 1000), one("нет", 5), { day: 1 }],
		});
		await s.add(one("2026-12-02", 1));
		expect(s.value()?.days).toEqual([
			one("2026-12-01", 1000),
			one("2026-12-02", 1),
		]);
		const broken = setup("мусор");
		await broken.add(one("2026-12-02", 1));
		expect(broken.value()?.days).toEqual([one("2026-12-02", 1)]);
	});
});

describe("createTimeSync", () => {
	it('Words без "time" — ничего не шлём, суммы ждут', async () => {
		const s = setup();
		await s.add(one("2026-12-02", 1000));
		await s.sync.hello(undefined);
		await s.sync.hello(["ai", "keys"]);
		expect(s.sent).not.toHaveBeenCalled();
		await s.sync.hello(TIME);
		expect(s.sent).toHaveBeenCalledTimes(1);
	});

	it("сумма дня в секундах, а не прибавка; повтор — то же число, Words возьмёт его один раз", async () => {
		const s = setup();
		await s.add(one("2026-12-02", 1234.6));
		await s.sync.hello(TIME);
		expect(s.sent).toHaveBeenLastCalledWith("device-1", [
			{
				learningCode: "en",
				nativeCode: "ru",
				day: "2026-12-02",
				seconds: 1.235,
			},
		]);
		await s.add(one("2026-12-02", 765.4));
		s.later(PAUSE_MS);
		await s.sync.hello(TIME);
		expect(s.sent.mock.lastCall?.[1]).toEqual([
			{ learningCode: "en", nativeCode: "ru", day: "2026-12-02", seconds: 2 },
		]);
		// Ничего нового — ничего не шлём.
		s.later(PAUSE_MS);
		await s.sync.hello(TIME);
		expect(s.sent).toHaveBeenCalledTimes(2);
	});

	it("уходят только изменившиеся дни", async () => {
		const s = setup();
		await s.add(one("2026-12-01", 1000));
		await s.sync.hello(TIME);
		await s.add(one("2026-12-02", 3000));
		s.later(PAUSE_MS);
		await s.sync.hello(TIME);
		expect(s.sent.mock.lastCall?.[1].map((i) => i.day)).toEqual(["2026-12-02"]);
	});

	it("не чаще раза в минуту; часы назад — не ждём", async () => {
		const s = setup();
		await s.add(one("2026-12-02", 1000));
		await s.sync.hello(TIME);
		await s.add(one("2026-12-02", 1000));
		s.later(PAUSE_MS - 1);
		await s.sync.hello(TIME);
		expect(s.sent).toHaveBeenCalledTimes(1);
		s.later(1);
		await s.sync.hello(TIME);
		expect(s.sent).toHaveBeenCalledTimes(2);
		await s.add(one("2026-12-02", 1000));
		s.later(-3_600_000);
		await s.sync.hello(TIME);
		expect(s.sent).toHaveBeenCalledTimes(3);
	});

	it("ошибка моста — суммы ждут следующей сверки, в журнале только код", async () => {
		let fail = true;
		const s = setup(undefined, async (...args) =>
			fail
				? { ok: false, code: "io", error: "секрет текста" }
				: queued(...args),
		);
		await s.add(one("2026-12-02", 1000));
		await s.sync.hello(TIME);
		expect(s.logs).toEqual(["[Words EX] время Practice не ушло в Words: io"]);
		fail = false;
		s.later(PAUSE_MS);
		await s.sync.hello(TIME);
		expect(s.sent).toHaveBeenCalledTimes(2);
		expect(s.sent.mock.lastCall?.[1][0]?.seconds).toBe(1);
		s.later(PAUSE_MS);
		await s.sync.hello(TIME);
		expect(s.sent).toHaveBeenCalledTimes(2);
	});

	it("ответ, записанный во время отправки, уйдёт в следующий раз", async () => {
		let release = () => {};
		const s = setup(undefined, async (...args) => {
			await new Promise<void>((r) => (release = r));
			return queued(...args);
		});
		await s.add(one("2026-12-02", 1000));
		const going = s.sync.hello(TIME);
		await vi.waitFor(() => expect(s.sent).toHaveBeenCalledTimes(1));
		await s.add(one("2026-12-02", 1000));
		release();
		await going;
		s.later(PAUSE_MS);
		const next = s.sync.hello(TIME);
		await vi.waitFor(() => expect(s.sent).toHaveBeenCalledTimes(2));
		release();
		await next;
		expect(s.sent.mock.lastCall?.[1][0]?.seconds).toBe(2);
	});

	it("день не больше суток; больше 400 дней — несколькими запросами", async () => {
		const days = Array.from({ length: MAX_ITEMS + 5 }, (_, i) =>
			one(new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10), 1),
		);
		days[0] = one(days[0]?.day ?? "", 100_000_000);
		const s = setup({ device: "d", days });
		await s.sync.hello(TIME);
		expect(s.sent.mock.calls.map(([, items]) => items.length)).toEqual([
			MAX_ITEMS,
			5,
		]);
		expect(s.sent.mock.calls[0]?.[1][0]?.seconds).toBe(86_400);
	});

	it("отправленные дни старше 30 стираются, неотправленные — нет", async () => {
		const s = setup();
		s.setNow(at(1));
		await s.add(one("2026-11-01", 1000));
		await s.add(one("2026-11-02", 1000));
		await s.sync.hello(TIME);
		await s.add(one("2026-10-01", 1000));
		s.setNow(at(2));
		await s.add(one("2026-12-02", 1000));
		expect(s.value()?.days).toMatchObject([
			{ day: "2026-11-02", sent: 1 },
			{ day: "2026-10-01" },
			{ day: "2026-12-02" },
		]);
	});

	it("без device (ответов не было) — нечего слать", async () => {
		const s = setup({ days: [one("2026-12-02", 1000)] });
		await s.sync.hello(TIME);
		expect(s.sent).not.toHaveBeenCalled();
	});
});
