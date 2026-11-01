import { describe, expect, it } from "vitest";
import { type Cue, cueAt } from "../../src/core/cues";
import { createHeard, diaryCue } from "../../src/core/diary";
import {
	IDLE,
	type NavKey,
	type NavState,
	onFrame,
	onKey,
} from "../../src/core/navigation";

const cue = (i: number, startMs: number, endMs: number): Cue => ({
	id: String(i),
	startMs,
	endMs,
	text: `c${i}`,
});
const cues = [
	cue(0, 1000, 3000),
	cue(1, 5000, 7000),
	cue(2, 8000, 9000),
	cue(3, 10000, 12000),
	cue(4, 13000, 15000),
];

function viewer(start: NavState = IDLE) {
	let state = start;
	let now = 0;
	const heard = createHeard();
	const counts: Record<string, number> = {};
	// Видео играет от `from` до `to`, кадр раз в 40 мс.
	const watch = (from: number, to: number) => {
		for (let ms = from; ms <= to; ms += 40) {
			heard.frame(ms);
			state = onFrame(state, ms, cues).state;
		}
		now = to;
	};
	return {
		watch,
		counts,
		// Показанная фраза доигрывает до конца, видео встаёт на паузу.
		finish() {
			if (state.kind !== "peek") throw new Error("нет подсмотра");
			const shown = cueAt(cues, state.index);
			watch(shown.startMs, shown.endMs + 40);
		},
		press(...keys: NavKey[]) {
			for (const key of keys) {
				const step = onKey(state, key, now, cues);
				const hit = diaryCue(key, step, cues, heard);
				if (hit) counts[hit.id] = (counts[hit.id] ?? 0) + 1;
				state = step.state;
			}
		},
	};
}

describe("счётчики дневника (F7)", () => {
	it("цикл С1: ← ← ↓ → → ↓", () => {
		const v = viewer();
		v.watch(0, 7500);
		for (const key of [
			"ArrowLeft",
			"ArrowLeft",
			"ArrowDown",
			"ArrowRight",
			"ArrowRight",
		] as const) {
			v.press(key);
			v.finish();
		}
		v.press("ArrowDown");
		expect(v.counts).toEqual({ 0: 2, 1: 2, 2: 1 });
	});

	it("быстрые ← без конца фразы: у первой фразы ← остаётся на ней и даёт +1", () => {
		const v = viewer();
		v.watch(0, 7500);
		v.press("ArrowLeft", "ArrowLeft", "ArrowLeft");
		expect(v.counts).toEqual({ 1: 1, 0: 2 });
	});

	it("↓ без подсмотра работает как ←", () => {
		const v = viewer();
		v.watch(0, 6000);
		v.press("ArrowDown");
		expect(v.counts).toEqual({ 1: 1 });
	});

	it("→ по ходу просмотра не пишет фразу, которой ещё не было", () => {
		const v = viewer();
		v.watch(0, 6000);
		v.press("ArrowRight");
		expect(v.counts).toEqual({});
	});

	it("→ пишет фразу, сыгранную подсмотром", () => {
		const v = viewer();
		v.watch(0, 6000);
		v.press("ArrowRight");
		v.finish();
		v.press("ArrowLeft");
		v.finish();
		v.press("ArrowRight");
		expect(v.counts).toEqual({ 1: 1, 2: 1 });
	});

	it("→ не пишет фразу, пропущенную перемоткой, хотя видео было дальше", () => {
		const v = viewer();
		v.watch(0, 3500);
		v.watch(10000, 12500);
		v.watch(3500, 3540);
		v.press("ArrowRight");
		expect(v.counts).toEqual({});
	});

	it("→ на последней фразе ничего не пишет", () => {
		const v = viewer();
		v.watch(0, 15500);
		v.press("ArrowLeft", "ArrowRight");
		expect(v.counts).toEqual({ 4: 1 });
	});

	it("→ после конца фраз ничего не пишет", () => {
		const v = viewer();
		v.watch(0, 15500);
		v.press("ArrowRight");
		expect(v.counts).toEqual({});
	});

	it("«всегда»: стрелки дневник не трогают", () => {
		const v = viewer({ kind: "follow", shown: -1, pending: null });
		v.watch(0, 6000);
		v.press("ArrowLeft", "ArrowRight", "ArrowDown");
		expect(v.counts).toEqual({});
	});

	it("↑, правый Shift, Пробел и H не записывают", () => {
		const v = viewer();
		v.watch(0, 6000);
		v.press("ArrowLeft", "ArrowUp", "ShiftRight", "Space", "KeyH");
		expect(v.counts).toEqual({ 1: 1 });
	});
});

describe("createHeard", () => {
	const play = (
		heard: ReturnType<typeof createHeard>,
		from: number,
		to: number,
	) => {
		for (let ms = from; ms <= to; ms += 40) heard.frame(ms);
	};

	it("reset забывает всё", () => {
		const heard = createHeard();
		play(heard, 1000, 3000);
		heard.reset();
		expect(heard.has(cue(0, 1000, 3000))).toBe(false);
	});

	it("реплика встык: пауза с заходом в неё — ещё не звучала", () => {
		const heard = createHeard();
		play(heard, 1000, 3060);
		expect(heard.has(cue(0, 1000, 3000))).toBe(true);
		expect(heard.has(cue(1, 3000, 5000))).toBe(false);
	});

	it("реплика короче порога, сыгранная целиком, — звучала", () => {
		const heard = createHeard();
		play(heard, 1000, 1200);
		expect(heard.has(cue(0, 1000, 1200))).toBe(true);
	});

	it("кадры раз в секунду — один кусок, прыжок на 2 с — два", () => {
		const slides = createHeard();
		for (const ms of [1000, 2000, 3000]) slides.frame(ms);
		expect(slides.has(cue(0, 1500, 2500))).toBe(true);

		const jump = createHeard();
		for (const ms of [1000, 3000]) jump.frame(ms);
		expect(jump.has(cue(0, 1500, 2500))).toBe(false);
	});

	it("кадр назад начинает новый кусок: между кусками не звучало", () => {
		const heard = createHeard();
		play(heard, 5000, 6000);
		play(heard, 1000, 2000);
		expect(heard.has(cue(0, 1000, 2000))).toBe(true);
		expect(heard.has(cue(1, 3000, 4000))).toBe(false);
	});
});
