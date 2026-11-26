import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Cue } from "../../src/core/cues";
import { translateWithSplit } from "../../src/core/llm/split";

const cuesOf = (from: number, n: number): Cue[] =>
	Array.from({ length: n }, (_, i) => ({
		id: String(from + i),
		startMs: 0,
		endMs: 1,
		text: `line ${from + i}`,
	}));

const ids = (cues: readonly Cue[]) => cues.map((c) => c.id);

beforeEach(() => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

// Подделка модели: `bad(cues)` — ответ на эти фразы невалиден.
function model(bad: (cues: readonly Cue[]) => boolean) {
	const calls: { ids: string[]; before: string[]; after: string[] }[] = [];
	const ask = async (
		cues: readonly Cue[],
		context: { before: readonly Cue[]; after: readonly Cue[] },
	) => {
		calls.push({
			ids: ids(cues),
			before: ids(context.before),
			after: ids(context.after),
		});
		return bad(cues)
			? ({ ok: false, reason: "невалидно" } as const)
			: ({
					ok: true,
					value: cues.map((c) => ({ id: c.id, ru: `ru ${c.id}`, idioms: [] })),
				} as const);
	};
	return { ask, calls };
}

const noContext = { before: [], after: [] };

describe("translateWithSplit", () => {
	it("валидный ответ — один запрос", async () => {
		const { ask, calls } = model(() => false);
		const result = await translateWithSplit(cuesOf(0, 10), noContext, ask);
		expect(calls).toHaveLength(1);
		expect(result.items).toHaveLength(10);
		expect(result.failed).toEqual([]);
	});

	it("невалидный один раз — повтор той же пачки, без деления", async () => {
		let first = true;
		const { ask, calls } = model(() => {
			const bad = first;
			first = false;
			return bad;
		});
		const result = await translateWithSplit(cuesOf(0, 10), noContext, ask);
		expect(calls.map((c) => c.ids.length)).toEqual([10, 10]);
		expect(result.items).toHaveLength(10);
	});

	it("невалидный дважды — пополам, обе половины переведены", async () => {
		const { ask, calls } = model((cues) => cues.length === 10);
		const result = await translateWithSplit(cuesOf(0, 10), noContext, ask);
		expect(calls.map((c) => c.ids.length)).toEqual([10, 10, 5, 5]);
		expect(result.items.map((i) => i.id)).toEqual(ids(cuesOf(0, 10)));
		expect(result.failed).toEqual([]);
	});

	it("делим рекурсивно до 5 фраз; меньше не делим — фразы остаются без перевода", async () => {
		const { ask, calls } = model((cues) => cues.some((c) => c.id === "3"));
		const result = await translateWithSplit(cuesOf(0, 20), noContext, ask);
		// 20 ×2 → 10 ×2 → 5 (с «3») ×2 и 5 без; правая половина 20 — сразу.
		expect(calls.map((c) => c.ids.length)).toEqual([
			20, 20, 10, 10, 5, 5, 5, 10,
		]);
		expect(result.failed).toEqual(
			["0", "1", "2", "3", "4"].map((id) => ({ id, reason: "invalid" })),
		);
		expect(result.items).toHaveLength(15);
	});

	it("половина получает соседей из пачки и её контекста", async () => {
		const { ask, calls } = model((cues) => cues.length === 10);
		await translateWithSplit(
			cuesOf(10, 10),
			{ before: cuesOf(5, 5), after: cuesOf(20, 5) },
			ask,
		);
		expect(calls[0]).toMatchObject({
			before: ["5", "6", "7", "8", "9"],
			after: ["20", "21", "22", "23", "24"],
		});
		// Левая половина: справа — начало правой.
		expect(calls[2]).toMatchObject({
			ids: ["10", "11", "12", "13", "14"],
			before: ["5", "6", "7", "8", "9"],
			after: ["15", "16", "17", "18", "19"],
		});
		// Правая: слева — конец левой.
		expect(calls[3]).toMatchObject({
			before: ["10", "11", "12", "13", "14"],
			after: ["20", "21", "22", "23", "24"],
		});
	});

	it("отказ модели — причина refusal, по последнему ответу на фразы", async () => {
		const ask = async () =>
			({ ok: false, reason: "отказ", refusal: true }) as const;
		const result = await translateWithSplit(cuesOf(0, 4), noContext, ask);
		expect(result.failed).toEqual(
			["0", "1", "2", "3"].map((id) => ({ id, reason: "refusal" })),
		);
	});

	it("сначала мусор, потом отказ — причина refusal", async () => {
		let n = 0;
		const ask = async () =>
			n++ === 0
				? ({ ok: false, reason: "мусор" } as const)
				: ({ ok: false, reason: "отказ", refusal: true } as const);
		const result = await translateWithSplit(cuesOf(0, 2), noContext, ask);
		expect(result.failed.map((f) => f.reason)).toEqual(["refusal", "refusal"]);
	});

	it("отказ — сразу пополам, без повтора той же пачки", async () => {
		const calls: number[] = [];
		const ask = async (cues: readonly Cue[]) => {
			calls.push(cues.length);
			return cues.some((c) => c.id === "3")
				? ({ ok: false, reason: "отказ", refusal: true } as const)
				: ({
						ok: true,
						value: cues.map((c) => ({ id: c.id, ru: `ru ${c.id}` })),
					} as const);
		};
		const result = await translateWithSplit(cuesOf(0, 20), noContext, ask);
		expect(calls).toEqual([20, 10, 5, 5, 10]);
		expect(result.failed).toEqual(
			["0", "1", "2", "3", "4"].map((id) => ({ id, reason: "refusal" })),
		);
		expect(result.items).toHaveLength(15);
	});

	it("ошибка сети не делит пачку, а уходит выше", async () => {
		const ask = vi.fn().mockRejectedValue(new Error("сеть"));
		await expect(
			translateWithSplit(cuesOf(0, 10), noContext, ask),
		).rejects.toThrow("сеть");
		expect(ask).toHaveBeenCalledTimes(1);
	});

	it("перегрузка посреди деления — полученное остаётся, остальное network без запросов", async () => {
		const overload = Object.assign(new Error("503"), { status: 503 });
		const calls: number[] = [];
		const ask = async (cues: readonly Cue[]) => {
			calls.push(cues.length);
			if (calls.length === 4) throw overload;
			return cues.some((c) => c.id === "3")
				? ({ ok: false, reason: "отказ", refusal: true } as const)
				: ({
						ok: true,
						value: cues.map((c) => ({ id: c.id, ru: `ru ${c.id}` })),
					} as const);
		};
		const result = await translateWithSplit(cuesOf(0, 20), noContext, ask);
		// 20 отказ → 10 отказ → 5 отказ (0–4) → 5 (5–9): 503; правая десятка — без запроса.
		expect(calls).toEqual([20, 10, 5, 5]);
		expect(result.items).toEqual([]);
		expect(result.failed).toEqual([
			...["0", "1", "2", "3", "4"].map((id) => ({ id, reason: "refusal" })),
			...cuesOf(5, 15).map((c) => ({ id: c.id, reason: "network" })),
		]);
	});

	it("ключ отвергнут посреди деления — ошибка уходит выше", async () => {
		const calls: number[] = [];
		const ask = async (cues: readonly Cue[]) => {
			calls.push(cues.length);
			if (calls.length === 4)
				throw Object.assign(new Error("401"), { status: 401 });
			return { ok: false, reason: "отказ", refusal: true } as const;
		};
		await expect(
			translateWithSplit(cuesOf(0, 20), noContext, ask),
		).rejects.toThrow("401");
	});

	it("отмена — больше не спрашиваем", async () => {
		const abort = new AbortController();
		const { ask, calls } = model(() => {
			abort.abort();
			return true;
		});
		const result = await translateWithSplit(
			cuesOf(0, 10),
			noContext,
			ask,
			abort.signal,
		);
		expect(calls).toHaveLength(1);
		expect(result.items).toEqual([]);
	});
});
