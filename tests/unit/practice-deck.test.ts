import { describe, expect, it } from "vitest";
import {
	askedCount,
	buildDeck,
	videoDuration,
} from "../../src/core/practice/deck";

const deck = (texts: string[], durationMs?: number, fromMs?: number) =>
	buildDeck({
		cues: texts.map((text, i) => ({
			id: String(i),
			startMs: i * 3000,
			endMs: i * 3000 + 2000,
			text,
		})),
		...(durationMs && { durationMs }),
		...(fromMs !== undefined && { fromMs }),
		repeats: "play",
		level: "half",
		asr: true,
	});

describe("videoDuration", () => {
	it("у видео длины нет — по данным плеера", () => {
		expect(videoDuration(Number.NaN, 20_000)).toBe(20_000);
		expect(videoDuration(0, 20_000)).toBe(20_000);
		expect(videoDuration(Number.NaN, 0)).toBeUndefined();
	});
	it("данных плеера нет — по видео", () => {
		expect(videoDuration(19_700, 0)).toBe(19_700);
	});
	it("сошлись — точная, нет (реклама) — плеера", () => {
		expect(videoDuration(19_700, 20_000)).toBe(19_700);
		expect(videoDuration(15_000, 200_000)).toBe(200_000);
	});
});

describe("buildDeck", () => {
	const texts = ["Red cats.", "Oh, yeah", "red cats", "Blue dogs."];
	it("сколько писать: междометия мимо, повторы — по настройке", () => {
		const { phrases } = deck(texts);
		expect(phrases).toHaveLength(4);
		expect(askedCount(phrases, "play")).toBe(2);
		expect(askedCount(phrases, "type")).toBe(3);
	});
	const many = (n: number) => Array.from({ length: n }, (_, i) => `Line ${i}`);
	it("длинное видео — круги по 20, до 40 строк — один", () => {
		const long = deck(many(60));
		expect(long.rounds).toEqual([
			{ from: 0, to: 20 },
			{ from: 20, to: 40 },
			{ from: 40, to: 60 },
		]);
		expect(deck(many(40)).rounds).toEqual([{ from: 0, to: 40 }]);
		expect(long).toMatchObject({ level: "half", asr: true, repeats: "play" });
	});
	it("с места: круги оттуда, за концом их нет", () => {
		// Фраза k звучит с 3k до 3k + 2 с.
		expect(deck(many(60), undefined, 16_000).rounds).toEqual([
			{ from: 5, to: 25 },
			{ from: 25, to: 45 },
			{ from: 45, to: 60 },
		]);
		expect(deck(many(60), undefined, 17_000).rounds[0]?.from).toBe(6);
		expect(deck(many(60), undefined, 999_000).rounds).toEqual([]);
	});
	it("фраз нет — кругов нет; за концом видео фраз нет", () => {
		expect(deck([]).rounds).toEqual([]);
		expect(deck(texts, 5000).phrases).toHaveLength(2);
	});
});
