import { describe, expect, it } from "vitest";
import { tokenize } from "../../src/core/cues";
import {
	idiomAt,
	idiomSegments,
	idiomSpan,
	idiomText,
} from "../../src/core/idioms";

const idiom = (tokens: number[], expr = "", meaning = "") => ({
	tokens,
	expr,
	meaning,
});
const slices = (text: string, tokens: number[], more: number[][] = []) =>
	idiomSegments(text, [idiom(tokens), ...more.map((t) => idiom(t))]).map((s) =>
		text.slice(s.start, s.end),
	);

describe("idiomSegments: индексы токенов → отрезки строки", () => {
	it("сплошная идиома — один отрезок с пробелом внутри", () => {
		const text = "She gave up on him.";
		expect(idiomSegments(text, [idiom([1, 2])])).toEqual([
			{ idiom: 0, start: 4, end: 11 },
		]);
		expect(text.slice(4, 11)).toBe("gave up");
	});

	it("разорванная идиома — один отрезок вместе с разрывающим словом", () => {
		const text = "We can pull it off.";
		expect(slices(text, [2, 4])).toEqual(["pull it off"]);
	});

	it("разрывающее слово чужой идиомы рвёт отрезок", () => {
		const text = "We can pull it off.";
		expect(slices(text, [3], [[2, 4]])).toEqual(["pull", "it", "off"]);
	});

	it("перенос строки рвёт отрезок", () => {
		expect(slices("I gave\nup.", [1, 2])).toEqual(["gave", "up"]);
	});

	it("общий токен достаётся первой идиоме; отрезки по порядку start", () => {
		const text = "She gave up on him.";
		const segs = idiomSegments(text, [idiom([2, 3]), idiom([1, 2])]);
		expect(segs.map((s) => [s.idiom, text.slice(s.start, s.end)])).toEqual([
			[1, "gave"],
			[0, "up on"],
		]);
	});

	it("номер вне реплики пропускается", () => {
		expect(slices("She gave up on him.", [1, 9])).toEqual(["gave"]);
	});

	it("апостроф и стяжения", () => {
		const text = "Don't give it up, man.";
		expect(tokenize(text).map((t) => t.text)).toEqual([
			"Don't",
			"give",
			"it",
			"up",
			"man",
		]);
		expect(slices(text, [1, 3])).toEqual(["give it up"]);
	});

	it("пустой список — пусто", () => {
		expect(idiomSegments("She gave up.", [])).toEqual([]);
	});
});

describe("idiomAt и idiomText", () => {
	it("токен в идиоме, в её разрыве и вне; при пересечении — первая", () => {
		const list = [idiom([2, 4]), idiom([4, 5])];
		expect(idiomAt(list, 1)).toBeNull();
		expect(idiomAt(list, 3)).toEqual({ idiom: list[0], index: 0 });
		expect(idiomAt(list, 4)).toEqual({ idiom: list[0], index: 0 });
		expect(idiomAt(list, 5)).toEqual({ idiom: list[1], index: 1 });
		expect(idiomAt(list, 6)).toBeNull();
	});

	it("слова выражения подряд, с разрывающими", () => {
		expect(idiomSpan(idiom([4, 2]))).toEqual([2, 3, 4]);
		expect(idiomSpan(idiom([]))).toEqual([]);
	});

	it("выражение как в реплике, с разрывающими словами", () => {
		expect(idiomText("We can pull it off.", idiom([2, 4], "pull off"))).toBe(
			"pull it off",
		);
	});

	it("номеров нет в реплике — expr", () => {
		expect(idiomText("Hi.", idiom([5], "pull off"))).toBe("pull off");
	});
});
