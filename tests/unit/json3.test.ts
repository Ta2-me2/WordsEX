import { describe, expect, it } from "vitest";
import {
	hasJson3Text,
	parseAsrJson3,
	parseJson3,
} from "../../src/adapters/platforms/youtube/json3";
import asrEdge from "../fixtures/json3-asr-edge.json";
import edge from "../fixtures/json3-edge.json";

describe("parseJson3", () => {
	const cues = parseJson3(edge);

	it("склеивает сегменты, сохраняет строки и сортирует по началу", () => {
		expect(cues.map((c) => c.text)).toEqual([
			"Hello there.",
			"Out of order",
			"Two\nlines",
		]);
	});

	it("пропускает события без текста, нулевой длительности и aAppend", () => {
		expect(cues).toHaveLength(3);
	});

	it("считает endMs и нумерует id по порядку", () => {
		expect(cues[0]).toMatchObject({ id: "0", startMs: 1000, endMs: 3000 });
		expect(cues[2]).toMatchObject({ id: "2", startMs: 4000, endMs: 5500 });
	});

	it("не падает на мусоре", () => {
		expect(parseJson3(null)).toEqual([]);
		expect(parseJson3({})).toEqual([]);
	});
});

describe("parseAsrJson3", () => {
	const words = parseAsrJson3(asrEdge);

	it("слово — сегмент с началом tStartMs + tOffsetMs; пометки, `+` и aAppend выпадают", () => {
		expect(words.map((w) => [w.text, w.startMs])).toEqual([
			["We", 1500],
			["met", 1800],
			["at", 2100],
			["9", 2300],
			["a.", 2500],
			["m.", 2500],
			["Gonna", 3000],
			["be", 3400],
			["Hi", 6000],
			['"there"', 6300],
		]);
	});

	it("конец — начало следующего слова с другим временем, но не дальше 1 с", () => {
		expect(words.map((w) => w.endMs)).toEqual([
			1800, 2100, 2300, 2500, 3000, 3000, 3400, 4400, 6300, 7300,
		]);
	});

	it("`>>` и isSpeakerChange — смена говорящего у следующего слова", () => {
		expect(words.filter((w) => w.turn).map((w) => w.text)).toEqual(["Hi"]);
	});

	it("не падает на мусоре", () => {
		expect(parseAsrJson3(null)).toEqual([]);
		expect(parseAsrJson3({ events: [{ segs: [{}] }] })).toEqual([]);
	});
});

describe("hasJson3Text", () => {
	it("пусто, без текста и только aAppend — нет; обычный ответ — да", () => {
		expect(hasJson3Text(null)).toBe(false);
		expect(hasJson3Text({})).toBe(false);
		expect(hasJson3Text({ events: [] })).toBe(false);
		expect(
			hasJson3Text({ events: [{ aAppend: 1, segs: [{ utf8: "x" }] }] }),
		).toBe(false);
		expect(hasJson3Text({ events: [{ segs: [{ utf8: " \n" }] }] })).toBe(false);
		expect(hasJson3Text({ events: [{ segs: [{ utf8: "Hi" }] }] })).toBe(true);
	});
});
