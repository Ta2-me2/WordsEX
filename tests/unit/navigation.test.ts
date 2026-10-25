import { describe, expect, it } from "vitest";
import type { Cue } from "../../src/core/cues";
import {
	BACK_THRESHOLD_MS,
	IDLE,
	type NavState,
	onExternal,
	onFrame,
	onKey,
} from "../../src/core/navigation";

const cue = (i: number, startMs: number, endMs: number): Cue => ({
	id: String(i),
	startMs,
	endMs,
	text: `c${i}`,
});
const cues = [cue(0, 1000, 3000), cue(1, 5000, 7000), cue(2, 8000, 9000)];
const peek = (
	index: number,
	awaitingPause = true,
	arrived = !awaitingPause,
): NavState => ({
	kind: "peek",
	index,
	awaitingPause,
	arrived,
});

// Фраза, на которую ушла перемотка (или null).
function target(step: ReturnType<typeof onKey>): number | null {
	const seek = step.effects.find((e) => e.type === "seek");
	if (seek?.type !== "seek") return null;
	return cues.findIndex((c) => c.startMs === seek.ms);
}

describe("← вне подсмотра", () => {
	it.each([
		["внутри фразы ровно 0,7 с", 1000 + BACK_THRESHOLD_MS, 0],
		["внутри фразы глубоко", 2900, 0],
		["внутри второй фразы < 0,7 с → предыдущая", 5300, 0],
		["между фразами → последняя закончившаяся", 4000, 0],
		["после всех фраз", 20000, 2],
		["внутри первой фразы < 0,7 с → она же", 1300, 0],
	])("%s", (_name, nowMs, expected) => {
		const step = onKey(IDLE, "ArrowLeft", nowMs, cues);
		expect(target(step)).toBe(expected);
		expect(step.state).toEqual(peek(expected, true, false));
		expect(step.effects.map((e) => e.type)).toEqual(["seek", "show", "play"]);
	});

	it("до первой фразы: гасим клавишу, ничего не делаем", () => {
		const step = onKey(IDLE, "ArrowLeft", 500, cues);
		expect(step.state).toEqual(IDLE);
		expect(step.effects).toEqual([{ type: "swallow" }]);
	});
});

describe("в подсмотре", () => {
	it("← → фраза раньше", () => {
		expect(target(onKey(peek(2, false), "ArrowLeft", 9000, cues))).toBe(1);
	});

	it("← на первой фразе остаётся на первой", () => {
		expect(target(onKey(peek(0, false), "ArrowLeft", 3000, cues))).toBe(0);
	});

	it("↓ повторяет показанную", () => {
		const step = onKey(peek(1, false), "ArrowDown", 7000, cues);
		expect(target(step)).toBe(1);
		expect(step.state).toEqual(peek(1, true, false));
	});

	it("→ следующая", () => {
		expect(target(onKey(peek(0, false), "ArrowRight", 3000, cues))).toBe(1);
	});

	it("→ на последней гасится", () => {
		const step = onKey(peek(2, false), "ArrowRight", 9000, cues);
		expect(step.state).toEqual(peek(2, false));
		expect(step.effects).toEqual([{ type: "swallow" }]);
	});

	it("Пробел скрывает фразу и играет", () => {
		const step = onKey(peek(1, false), "Space", 7000, cues);
		expect(step.state).toEqual(IDLE);
		expect(step.effects).toEqual([{ type: "hide" }, { type: "play" }]);
	});
});

describe("вне подсмотра", () => {
	it("↓ без показанной работает как ←", () => {
		expect(target(onKey(IDLE, "ArrowDown", 2900, cues))).toBe(0);
	});

	it("→ внутри фразы → следующая", () => {
		expect(target(onKey(IDLE, "ArrowRight", 2000, cues))).toBe(1);
	});

	it("→ между фразами → ближайшая впереди", () => {
		expect(target(onKey(IDLE, "ArrowRight", 4000, cues))).toBe(1);
	});

	it("→ до первой фразы → первая", () => {
		expect(target(onKey(IDLE, "ArrowRight", 0, cues))).toBe(0);
	});

	it("Пробел уходит сайту", () => {
		expect(onKey(IDLE, "Space", 2000, cues).effects).toEqual([
			{ type: "passThrough" },
		]);
	});

	it("без субтитров все клавиши уходят сайту", () => {
		expect(onKey(IDLE, "ArrowLeft", 2000, []).effects).toEqual([
			{ type: "passThrough" },
		]);
	});
});

describe("onFrame", () => {
	it("старый кадр за концом фразы до прихода перемотки паузу не ставит", () => {
		const step = onFrame(peek(0), 9000, cues);
		expect(step.effects).toEqual([]);
		expect(step.state).toEqual(peek(0, true, false));
	});

	it("кадр у начала фразы отмечает приход перемотки", () => {
		expect(onFrame(peek(0), 1000, cues).state).toEqual(peek(0, true, true));
	});

	it("до конца фразы ничего не делает", () => {
		expect(onFrame(peek(0, true, true), 2999, cues).effects).toEqual([]);
	});

	it("в конце фразы ставит паузу один раз, фраза остаётся видна", () => {
		const step = onFrame(peek(0, true, true), 3000, cues);
		expect(step.effects).toEqual([{ type: "pause" }]);
		expect(step.state).toEqual(peek(0, false, true));
		expect(onFrame(step.state, 3040, cues).effects).toEqual([]);
	});

	it("вне подсмотра ничего не делает", () => {
		expect(onFrame(IDLE, 3000, cues).effects).toEqual([]);
	});
});

describe("onExternal", () => {
	it("отменяет подсмотр и отложенную паузу", () => {
		const step = onExternal(peek(1));
		expect(step.state).toEqual(IDLE);
		expect(step.effects).toEqual([{ type: "hide" }]);
		expect(onFrame(step.state, 7000, cues).effects).toEqual([]);
	});

	it("в idle ничего не делает", () => {
		expect(onExternal(IDLE).effects).toEqual([]);
	});
});
