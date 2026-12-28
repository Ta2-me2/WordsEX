import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	createRatePrompt,
	RATE_EVERY,
	type RateState,
	rateState,
} from "../../src/core/rate-prompt";

let stored: unknown;
let ended: string | null;
const hold = vi.fn();
const open = vi.fn();
const make = () =>
	createRatePrompt({
		load: async () => stored,
		save: async (s) => {
			stored = s;
		},
		endedVideo: () => ended,
		hold,
		open,
	});
const now = () => stored as RateState;
const watch = async (p: ReturnType<typeof make>, from: number, to: number) => {
	for (let i = from; i <= to; i++) await p.translated(`v${i}`, 1);
};

beforeEach(() => {
	stored = undefined;
	ended = null;
	vi.clearAllMocks();
});

describe("просьба оценить (этап 37c)", () => {
	it("на десятом разном видео, а не на девятом; повтор и недоперевод не считаются", async () => {
		const p = make();
		await watch(p, 1, 9);
		await p.translated("v9", 1);
		await p.translated("half", 0.5);
		ended = "v9";
		await p.tick();
		expect(p.view.value).toBeNull();
		await p.translated("v10", 0.95);
		await p.tick();
		expect(p.view.value).toBe(10);
	});

	it("только когда видео кончилось; началось другое — звёздочки нет", async () => {
		const p = make();
		await watch(p, 1, 10);
		await p.tick();
		expect(p.view.value).toBeNull();
		ended = "v10";
		await p.tick();
		expect(p.view.value).toBe(10);
		ended = null;
		await p.tick();
		expect(p.view.value).toBeNull();
		// Реклама после конца спрятала — вернулась на том же видео.
		ended = "v10";
		await p.tick();
		expect(p.view.value).toBe(10);
		expect(now().shown).toBe(1);
	});

	it("«Later» — ещё через 10 видео, помнится после перезапуска", async () => {
		let p = make();
		await watch(p, 1, 10);
		ended = "v10";
		await p.tick();
		await p.later();
		await p.tick();
		expect(p.view.value).toBeNull();
		p = make();
		await watch(p, 11, 19);
		ended = "v19";
		await p.tick();
		expect(p.view.value).toBeNull();
		await watch(p, 20, 20);
		ended = "v20";
		await p.tick();
		expect(p.view.value).toBe(20);
	});

	it("«Rate» открывает магазин; после него и «Don’t ask again» — тишина и пустой счётчик", async () => {
		for (const act of ["rate", "never"] as const) {
			stored = undefined;
			let p = make();
			await watch(p, 1, 10);
			ended = "v10";
			await p.tick();
			await p[act]();
			expect(p.view.value).toBeNull();
			expect(open).toHaveBeenCalledTimes(1);
			p = make();
			await watch(p, 11, 40);
			ended = "v40";
			await p.tick();
			expect(p.view.value).toBeNull();
			expect(now()).toMatchObject({ videos: [], done: true });
		}
	});

	it("не ответили на трёх видео подряд — как «Later»", async () => {
		const p = make();
		await watch(p, 1, 10);
		for (const key of ["v10", "a", "b"]) {
			ended = key;
			await p.tick();
			expect(p.view.value).toBe(10);
		}
		expect(now()).toMatchObject({ next: 10 + RATE_EVERY, shown: 0 });
		ended = "c";
		await p.tick();
		expect(p.view.value).toBeNull();
	});

	it("битое значение в хранилище — счёт с начала", () => {
		for (const raw of [null, 5, "x", {}, { videos: 3 }])
			expect(rateState(raw)).toMatchObject({
				videos: [],
				next: 10,
				done: false,
			});
	});
});
