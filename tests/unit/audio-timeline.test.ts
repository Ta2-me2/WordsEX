import { describe, expect, it } from "vitest";
import {
	createTimeline,
	locate,
	type Timeline,
} from "../../src/adapters/audio/timeline";

const STEP = 16;
const T0 = 1_000_000;

/** Видео играет с `fromMs` по `toMs` со скоростью часов; возвращает время часов после последнего кадра. */
function play(
	tl: Timeline,
	fromMs: number,
	toMs: number,
	epoch0: number,
	{ playing = true, drift = 0 } = {},
) {
	let epoch = epoch0;
	for (let ms = fromMs; ms <= toMs; ms += STEP) {
		tl.frame(ms + (ms - fromMs) * drift, epoch, playing);
		epoch += STEP;
	}
	return epoch;
}

const phrase = { startMs: 1000, endMs: 3000, fromMs: 750, toMs: 3250 };

describe("locate", () => {
	it("сплошное воспроизведение: клип целиком, ±250 мс", () => {
		const tl = createTimeline();
		const end = play(tl, 0, 5000, T0);
		const got = locate(tl.segments(), { ...phrase }, end);
		if (got.kind !== "cut") throw new Error(got.kind);
		expect(got.full).toBe(true);
		expect(got.fromMs).toBe(750);
		expect(got.toMs).toBe(3250);
		expect(Math.abs(got.toEpoch - got.fromEpoch - 2500)).toBeLessThanOrEqual(1);
	});

	it("недоигранная фраза: конца нет — отказ", () => {
		const tl = createTimeline();
		const end = play(tl, 0, 2000, T0);
		expect(locate(tl.segments(), phrase, end).kind).toBe("fail");
		const later = play(tl, 2016, 3300, end);
		const got = locate(tl.segments(), phrase, later);
		expect(got.kind).toBe("cut");
		if (got.kind === "cut") expect(got.full).toBe(true);
	});

	it("← посреди фразы: лучший частичный кусок", () => {
		const tl = createTimeline();
		const mid = play(tl, 0, 2000, T0);
		const end = play(tl, 1000, 3100, mid);
		tl.frame(3100, end, false);
		const got = locate(tl.segments(), { ...phrase }, end + 50);
		if (got.kind !== "cut") throw new Error(got.kind);
		expect(got.full).toBe(false);
		expect(Math.abs(got.fromMs - 1000)).toBeLessThan(STEP);
		expect(Math.abs(got.toMs - 3100)).toBeLessThan(STEP);
	});

	it("границы уже обрезаны по соседям: режем ровно их", () => {
		const tl = createTimeline();
		const end = play(tl, 0, 5000, T0);
		const got = locate(
			tl.segments(),
			{ startMs: 1000, endMs: 3000, fromMs: 900, toMs: 3100 },
			end,
		);
		if (got.kind !== "cut") throw new Error(got.kind);
		expect(got.full).toBe(true);
		expect(got.fromMs).toBe(900);
		expect(got.toMs).toBe(3100);
		expect(Math.abs(got.toEpoch - got.fromEpoch - 2200)).toBeLessThanOrEqual(1);
	});

	it("не 1×: кусков нет — отказ", () => {
		const tl = createTimeline();
		const end = play(tl, 0, 5000, T0, { playing: false });
		expect(locate(tl.segments(), phrase, end).kind).toBe("fail");
	});

	it("пауза не продлевает кусок", () => {
		const tl = createTimeline();
		const end = play(tl, 0, 2000, T0);
		tl.frame(2000, end, false);
		tl.frame(3300, end + 5000, false);
		expect(locate(tl.segments(), phrase, end + 5000).kind).toBe("fail");
	});

	it("кусок старше 30 с не используется", () => {
		const tl = createTimeline();
		const end = play(tl, 0, 5000, T0);
		expect(locate(tl.segments(), phrase, end).kind).toBe("cut");
		expect(locate(tl.segments(), phrase, end + 40_000).kind).toBe("fail");
	});

	it("время клипа считается от ближайшей точки: дрейф не копится", () => {
		const tl = createTimeline();
		// Видео уходит на 10 мс вперёд за каждые 10 000 мс часов.
		const end = play(tl, 0, 10_000, T0, { drift: 0.001 });
		const got = locate(
			tl.segments(),
			{ startMs: 9000, endMs: 9500, fromMs: 8750, toMs: 9750 },
			end,
		);
		if (got.kind !== "cut") throw new Error(got.kind);
		// Клип начинается с метки 8750: она показана на ~9 мс часов раньше: ближайшая точка это учитывает.
		const real = T0 + 8750 / 1.001;
		expect(Math.abs(got.fromEpoch - real)).toBeLessThan(20);
	});

	it("прыжок больше джиттера — новый кусок", () => {
		const tl = createTimeline();
		const mid = play(tl, 0, 1000, T0);
		play(tl, 5000, 6000, mid);
		expect(tl.segments()).toHaveLength(2);
		const back = createTimeline();
		const mid2 = play(back, 5000, 6000, T0);
		play(back, 1000, 2000, mid2);
		expect(back.segments()).toHaveLength(2);
	});
});
