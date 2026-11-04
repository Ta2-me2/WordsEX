import { describe, expect, it } from "vitest";
import {
	noRight,
	PREROLL_MS,
	TAIL_MS,
	toSteps,
} from "../../src/adapters/audio/collect";
import type { AudioLine } from "../../src/core/audio-plan";
import type { Cue } from "../../src/core/cues";

const line = (cueId: string, startMs: number, endMs: number): AudioLine => ({
	cueId,
	startMs,
	endMs,
	text: cueId,
	wordIds: [],
	peekKeys: [`v:${cueId}`],
});

const cue = (id: string, startMs: number, endMs: number): Cue => ({
	id,
	startMs,
	endMs,
	text: id,
});

describe("toSteps", () => {
	it("перемотка раньше клипа на 500 мс, играть до конца клипа и запаса", () => {
		const [step] = toSteps([line("2", 4000, 6000)], []);
		expect(step).toMatchObject({
			fromMs: 3750,
			toMs: 6250,
			seekMs: 3750 - PREROLL_MS,
			untilMs: 6250 + TAIL_MS,
		});
	});

	it("перемотка не уходит ниже нуля", () => {
		const [step] = toSteps([line("1", 100, 900)], []);
		expect(step?.fromMs).toBe(0);
		expect(step?.seekMs).toBe(0);
	});

	it("границы — по соседним фразам сессии", () => {
		const [step] = toSteps(
			[line("2", 4000, 6000)],
			[cue("1", 1000, 3900), cue("2", 4000, 6000), cue("3", 6100, 8000)],
		);
		expect(step).toMatchObject({ fromMs: 3900, toMs: 6100 });
	});

	it("порядок по времени", () => {
		const steps = toSteps([line("b", 9000, 10_000), line("a", 1000, 2000)], []);
		expect(steps.map((s) => s.cueId)).toEqual(["a", "b"]);
	});
});

describe("noRight", () => {
	it("отказ Chrome про вызов расширения — нет права", () => {
		expect(
			noRight(
				"Error: Extension has not been invoked for the current page (see activeTab permission).",
			),
		).toBe(true);
		expect(noRight("activeTab")).toBe(true);
	});
	it("другие ошибки захвата — не про право", () => {
		expect(noRight("Cannot capture a tab with an active stream")).toBe(false);
	});
});
