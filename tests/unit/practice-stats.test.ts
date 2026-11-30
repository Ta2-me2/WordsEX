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
	// Флаги → [correct, right, kind] для верного и неверного ответа из двух слов.
	it.each<[boolean, boolean, boolean, unknown[], unknown[]]>([
		[false, false, false, [2, true, "right"], [1, false, "wrong"]],
		[false, true, false, [2, false, "help"], [1, false, "wrong"]],
		[false, false, true, [2, true, "right"], [2, true, "right"]],
		[false, true, true, [2, false, "help"], [2, false, "help"]],
		[true, false, false, [0, false, "help"], [0, false, "help"]],
		[true, true, false, [0, false, "help"], [0, false, "help"]],
		[true, false, true, [0, false, "help"], [0, false, "help"]],
		[true, true, true, [0, false, "help"], [0, false, "help"]],
	])(
		"показали %s, слово дано %s, прощено %s",
		(revealed, wordGiven, forgiven, right, wrong) => {
			const flags = { revealed, wordGiven, forgiven };
			const brief = (a: Answer) => [a.correct, a.right, a.kind];
			expect(brief(good(0, flags))).toEqual(right);
			expect(brief(bad(0, flags))).toEqual(wrong);
			expect(good(0, flags).forgiven).toBe(forgiven && !revealed);
		},
	);

	it("почти — засчитано, группа «верно»", () => {
		const a = answer(0, "Das Haus ist groß", ["das", "haus", "ist", "gross"]);
		expect([a.right, a.kind, a.correct]).toEqual([true, "right", 4]);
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
			asked: 0,
			correct: 0,
			accuracy: 0,
			right: 0,
			help: 0,
			wrong: 0,
			bestRun: 0,
			ms: 0,
			lines: [],
			missed: [],
		}));

	it("самая длинная серия: «почти» её не рвёт, подсказка и ошибка рвут", () => {
		const almost = answer(9, "groß", ["gross"]);
		const helped = good(5, { wordGiven: true });
		const run = [good(0), good(1), almost, helped, good(2), bad(6), good(3)];
		expect(summarize(run)).toMatchObject({
			bestRun: 3,
			right: 5,
			help: 1,
			wrong: 1,
		});
	});

	it("группы не пересекаются: сумма — число строк", () => {
		const flags = [false, true];
		const all = flags.flatMap((revealed) =>
			flags.flatMap((wordGiven) =>
				flags.flatMap((forgiven) =>
					[good, bad].map((make) => make(0, { revealed, wordGiven, forgiven })),
				),
			),
		);
		const { phrases, right, help, wrong } = summarize(all);
		expect(right + help + wrong).toBe(phrases);
	});

	it("строки — по порядку клипа; время складывается", () => {
		const list = [
			{ ...good(7), ms: 1000 },
			{ ...bad(2), ms: 500 },
		];
		expect(summarize(list)).toMatchObject({
			ms: 1500,
			lines: [
				{ index: 2, kind: "wrong" },
				{ index: 7, kind: "right" },
			],
		});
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
			asked: 11,
			correct: 6,
			accuracy: 6 / 11,
			right: 1,
			help: 1,
			wrong: 2,
			bestRun: 1,
			ms: 0,
			lines: [
				{ index: 0, kind: "wrong" },
				{ index: 1, kind: "wrong" },
				{ index: 2, kind: "help" },
				{ index: 3, kind: "right" },
			],
			missed: [0, 1, 2],
		});
	});
});
