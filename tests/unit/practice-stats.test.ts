import { describe, expect, it } from "vitest";
import { markAnswer, wordsOf } from "../../src/core/practice/marking";
import {
	type Answer,
	answerOf,
	missedOf,
	summarize,
} from "../../src/core/practice/stats";

const PLAIN = { revealed: false, wordGiven: false, forgiven: false };
const answer = (
	index: number,
	phrase: string,
	boxes: string[],
	flags: Partial<typeof PLAIN> = {},
	key = phrase,
): Answer => {
	const words = wordsOf(phrase);
	const asked = words.map((_, i) => i);
	const result = markAnswer(words, asked, boxes);
	return answerOf(index, key, result, { ...PLAIN, ...flags });
};
const good = (index: number, flags = {}, key = "k") =>
	answer(index, "up down", ["up", "down"], flags, key);
const bad = (index: number, flags = {}, key = "k") =>
	answer(index, "up down", ["up", "no"], flags, key);

describe("answerOf", () => {
	// Флаги → [correct, right, perfect] для верного и неверного ответа из двух слов.
	it.each<[boolean, boolean, boolean, unknown[], unknown[]]>([
		[false, false, false, [2, true, true], [1, false, false]],
		[false, true, false, [2, false, true], [1, false, false]],
		[false, false, true, [2, true, true], [2, true, true]],
		[false, true, true, [2, false, true], [2, false, true]],
		[true, false, false, [0, false, false], [0, false, false]],
		[true, true, false, [0, false, false], [0, false, false]],
		[true, false, true, [0, false, false], [0, false, false]],
		[true, true, true, [0, false, false], [0, false, false]],
	])(
		"показали %s, слово дано %s, прощено %s",
		(revealed, wordGiven, forgiven, right, wrong) => {
			const flags = { revealed, wordGiven, forgiven };
			const brief = (a: Answer) => [a.correct, a.right, a.perfect];
			expect(brief(good(0, flags))).toEqual(right);
			expect(brief(bad(0, flags))).toEqual(wrong);
			expect(good(0, flags).forgiven).toBe(forgiven && !revealed);
		},
	);

	it("почти — засчитано, но не идеально", () => {
		const a = answer(0, "Das Haus ist groß", ["das", "haus", "ist", "gross"]);
		expect([a.right, a.perfect, a.correct]).toEqual([true, false, 4]);
	});
});

describe("missedOf", () => {
	it("решает последний ответ на строку", () => {
		expect(missedOf([bad(0), good(3)])).toEqual([]);
		expect(missedOf([good(0), bad(3)])).toEqual([3]);
	});
	it("разные строки — по порядку клипа, повтор — один раз", () => {
		const list = [bad(5, {}, "b"), bad(1, {}, "a"), bad(7, {}, "a")];
		expect(missedOf(list)).toEqual([5, 7]);
		expect(missedOf([bad(5, {}, "b"), bad(1, {}, "a")])).toEqual([1, 5]);
	});
});

describe("summarize", () => {
	it("пусто", () =>
		expect(summarize([])).toEqual({
			phrases: 0,
			accuracy: 0,
			perfect: 0,
			bestRun: 0,
			missed: [],
		}));

	it("самая длинная серия, «почти» её рвёт", () => {
		const almost = answer(9, "groß", ["gross"]);
		const run = [good(0), good(1), almost, good(2), good(3), good(4), bad(5)];
		expect(summarize(run).bestRun).toBe(3);
		expect(summarize(run).perfect).toBe(5);
	});

	// «A sitting, start to end» из DictationChecks.swift, без очереди и дней.
	it("заход целиком", () => {
		const list = [
			answer(0, "one two three four", ["one", "xx", "yy", "four"]),
			answer(1, "red green blue", ["red", "green", "bleu"]),
			answer(2, "up down", ["up", "down"], { revealed: true }),
			answer(3, "left right", ["left", "right"]),
		];
		expect(summarize(list)).toEqual({
			phrases: 4,
			accuracy: 6 / 11,
			perfect: 1,
			bestRun: 1,
			missed: [0, 1, 2],
		});
	});
});
