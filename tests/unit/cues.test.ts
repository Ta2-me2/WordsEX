// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseJson3 } from "../../src/adapters/platforms/youtube/json3";
import { cleanCues } from "../../src/core/clean";
import {
	type Cue,
	findCueAt,
	lastEndedBefore,
	textWidth,
	tokenize,
	WORD_GAP,
} from "../../src/core/cues";
import { parseTtml } from "../../src/core/formats/ttml";
import sdh from "../fixtures/json3-sdh.json";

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

describe("textWidth", () => {
	it.each([
		["латиница — по знаку", "So we went down there.", 22],
		["кириллица чуть шире", "Привет", 6.48],
		["иероглифы и хангыль — вдвое", "映画を 영화", 11],
		[
			"надстрочные знаки и границы слов места не занимают",
			`é${WORD_GAP}a\u0301`,
			2,
		],
		["пусто", "", 0],
	])("%s", (_, text, width) => {
		expect(textWidth(text)).toBeCloseTo(width, 5);
	});
});

describe("tokenize", () => {
	const words = (text: string) => tokenize(text).map((t) => t.text);

	it.each([
		["Don't bother, choom.", ["Don't", "bother", "choom"]],
		["I can’t, I won't.", ["I", "can’t", "I", "won't"]],
		["We're gonna wanna go.", ["We're", "gonna", "wanna", "go"]],
		["Says he likes 'em.", ["Says", "he", "likes", "'em"]],
		["'Cause I said so.", ["'Cause", "I", "said", "so"]],
		["What's he scrollin', anyway?", ["What's", "he", "scrollin'", "anyway"]],
		["The boys' room.", ["The", "boys'", "room"]],
		[
			"Know-it-all! A well-known fact.",
			["Know-it-all", "A", "well-known", "fact"],
		],
		["Wait—what? No--never.", ["Wait", "what", "No", "never"]],
		["Well – maybe.", ["Well", "maybe"]],
		["I mean… No.", ["I", "mean", "No"]],
		[
			"♪ 10:15 on a Saturday night ♪",
			["10:15", "on", "a", "Saturday", "night"],
		],
		[
			"It costs 3.5 bucks, or 1,000.",
			["It", "costs", "3.5", "bucks", "or", "1,000"],
		],
		[
			"She said 'Hello' to Mr. Smith.",
			["She", "said", "Hello", "to", "Mr", "Smith"],
		],
		['What\'s a "film"?', ["What's", "a", "film"]],
		["Roman's into film.", ["Roman's", "into", "film"]],
		["", []],
		["… ♪ —", []],
	])("%j", (text, expected) => {
		expect(words(text)).toEqual(expected);
	});

	it("номера сквозные через строки диалога, смещения указывают в текст", () => {
		const text = "He's got his camera.\nSo?";
		expect(tokenize(text)).toEqual([
			{ i: 0, text: "He's", start: 0, end: 4 },
			{ i: 1, text: "got", start: 5, end: 8 },
			{ i: 2, text: "his", start: 9, end: 12 },
			{ i: 3, text: "camera", start: 13, end: 19 },
			{ i: 4, text: "So", start: 21, end: 23 },
		]);
	});

	it("на всех репликах фикстур: слово — ровно кусок текста, номера подряд", () => {
		const all = [
			...cleanCues(
				parseTtml(readFileSync("tests/fixtures/netflix-cc.ttml", "utf8")).cues,
			),
			...cleanCues(parseJson3(sdh)),
		];
		for (const c of all) {
			const tokens = tokenize(c.text);
			expect(tokens.length).toBeGreaterThan(0);
			tokens.forEach((t, i) => {
				expect(t.i).toBe(i);
				expect(c.text.slice(t.start, t.end)).toBe(t.text);
			});
		}
	});
});
