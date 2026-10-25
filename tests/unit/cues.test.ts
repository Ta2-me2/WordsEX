import { describe, expect, it } from "vitest";
import { type Cue, findCueAt, lastEndedBefore } from "../../src/core/cues";

const cue = (i: number, startMs: number, endMs: number): Cue => ({
	id: String(i),
	startMs,
	endMs,
	text: `c${i}`,
});
const cues = [cue(0, 1000, 2000), cue(1, 3000, 4000), cue(2, 4000, 5000)];

describe("findCueAt", () => {
	it.each([
		[0, -1],
		[999, -1],
		[1000, 0],
		[1999, 0],
		[2000, -1],
		[2500, -1],
		[3500, 1],
		[4000, 2],
		[5000, -1],
		[9000, -1],
	])("%i мс → %i", (ms, expected) => {
		expect(findCueAt(cues, ms)).toBe(expected);
	});

	it("пустой список", () => {
		expect(findCueAt([], 100)).toBe(-1);
	});
});

describe("lastEndedBefore", () => {
	it.each([
		[0, -1],
		[1500, -1],
		[2000, 0],
		[2500, 0],
		[3500, 0],
		[4000, 1],
		[9000, 2],
	])("%i мс → %i", (ms, expected) => {
		expect(lastEndedBefore(cues, ms)).toBe(expected);
	});
});
