import { describe, expect, it } from "vitest";
import {
	accuracy,
	compared,
	drawHint,
	giveLetter,
	giveWord,
	isFaulty,
	isPerfect,
	isRight,
	markAnswer,
	mistakes,
	sameWord,
	wordsOf,
} from "../../src/core/practice/marking";

// Случаи — из ../Words/Tests/DictationChecks.swift; `grade` в Practice нет.

const every = (words: readonly string[]) => words.map((_, i) => i);
const inBoxes = (boxes: string[], phrase: string) => {
	const words = wordsOf(phrase);
	return markAnswer(words, every(words), boxes);
};
const mark = (typed: string, phrase: string) => {
	const count = wordsOf(phrase).length;
	const given = wordsOf(typed);
	const boxes = Array.from({ length: count }, (_, i) =>
		i === count - 1 ? given.slice(i).join(" ") : (given[i] ?? ""),
	);
	return inBoxes(boxes, phrase);
};
const marks = (typed: string, phrase: string) =>
	mark(typed, phrase).words.map((w) => w.mark);

describe("что считается словом", () => {
	it.each([
		["I want to be here", ["I", "want", "to", "be", "here"]],
		["I don't want to", ["I", "don't", "want", "to"]],
		["a well-known face", ["a", "well-known", "face"]],
		["Das Haus ist groß.", ["Das", "Haus", "ist", "groß"]],
		["Hello! How are you?", ["Hello", "How", "are", "you"]],
		["   ", []],
		["I am 30", ["I", "am", "30"]],
	])("%s", (text, words) => expect(wordsOf(text)).toEqual(words));
});

describe("подсказка под клеткой", () => {
	it("первая буква, длина, ничего", () => {
		expect(drawHint("firstLetter", "don't")).toBe("d····");
		expect(drawHint("firstLetter", "I")).toBe("I");
		expect(drawHint("length", "house")).toBe("·····");
		expect(drawHint("none", "house")).toBe("—");
		expect(drawHint("none", "")).toBe("");
	});
});

describe("проверка ответа", () => {
	it("верный ответ", () => {
		const phrase = "I don't want to be here every day";
		const result = mark(phrase, phrase);
		expect(isRight(result) && isPerfect(result)).toBe(true);
		expect(mistakes(result)).toBe(0);
		expect(result.words).toHaveLength(8);
		expect(accuracy(result)).toBe(1);
	});

	it("регистр и апостроф не важны", () => {
		const result = mark(
			"i dont want to be here every day",
			"I don't want to be here every day",
		);
		expect(result.words[0]?.mark).toBe("right");
		expect(result.words[1]?.mark).toBe("right");
		expect(isRight(result)).toBe(true);
	});

	it("ss вместо ß — почти: не ошибка, но и не идеально", () => {
		const result = mark("Das Haus ist gross", "Das Haus ist groß");
		expect(result.words[3]?.mark).toBe("almost");
		expect(isRight(result)).toBe(true);
		expect(isPerfect(result)).toBe(false);
	});

	it("знак опущен, буква расписана, другое слово", () => {
		const second = (typed: string) => marks(typed, "Der Bär ist hier")[1];
		expect(second("Der Bar ist hier")).toBe("almost");
		expect(second("Der Baer ist hier")).toBe("almost");
		expect(second("Der Ball ist hier")).toBe("wrong");
	});

	it("слова не на месте, короткий ответ", () => {
		const result = mark(
			"I want to be there every day",
			"I don't want to be here every day",
		);
		const found = result.words.map((w) => w.mark);
		expect(found).toContain("wrong");
		expect(found).toContain("missing");
		expect(isRight(result)).toBe(false);
	});

	it("лишние слова", () => {
		const result = mark("the house is big and warm", "the house is big");
		expect(result.extra).toEqual(["and", "warm"]);
		expect(isRight(result)).toBe(false);
	});

	it("пустой ответ", () => {
		const result = mark("", "the house is big");
		expect(result.words.every((w) => w.mark === "missing")).toBe(true);
		expect(accuracy(result)).toBe(0);
		expect(accuracy({ words: [], extra: [] })).toBe(0);
	});

	it("одно и три слова мимо", () => {
		const one = mark("the house is small", "the house is big");
		expect(accuracy(one)).toBeCloseTo(0.75);
		expect(mistakes(one)).toBe(1);
		expect(mistakes(mark("a house was small", "the house is big"))).toBe(3);
	});
});

describe("клетки", () => {
	it("слово посреди меняется одно", () => {
		const result = inBoxes(["the", "house", "is", "small"], "the house is big");
		expect(result.words.filter(isFaulty)).toHaveLength(1);
	});

	it("пустая клетка держит место", () => {
		const result = inBoxes(["the", "", "is", "big"], "the house is big");
		expect(result.words.map((w) => w.mark)).toEqual([
			"right",
			"missing",
			"right",
			"right",
		]);
	});

	it("два слова в одной клетке читаются как два", () => {
		const result = inBoxes(["the house", "is", "big", ""], "the house is big");
		expect(result.words.every((w) => w.mark === "right")).toBe(true);
		expect(result.extra).toEqual([]);
	});

	it("одна пунктуация — пустая клетка", () => {
		expect(inBoxes(["...", "Tag"], "guten Tag").words[0]?.mark).toBe("missing");
	});
});

describe("допуски песен", () => {
	it.each([
		["lovin'", "loving"],
		["lovin’", "loving"],
		["lovin", "loving"],
		["thinkin'", "thinking"],
		["'cause", "because"],
		["cause", "because"],
		["ok", "okay"],
		["21", "twenty-one"],
		["21", "twenty one"],
		["0", "zero"],
		["13", "thirteen"],
		["40", "forty"],
		["1st", "first"],
		["12th", "twelfth"],
		["20th", "twentieth"],
		["22nd", "twenty-second"],
		["30th", "thirtieth"],
		["100", "hundred"],
		["1000", "one thousand"],
		["I'M", "im"],
	])("%s = %s", (a, b) => {
		expect(sameWord(a, b)).toBe(true);
		expect(sameWord(b, a)).toBe(true);
	});

	it.each([
		["thin", "thing"],
		["win", "wing"],
		["kin", "king"],
		["gonna", "going"],
		["'em", "them"],
		["cuz", "because"],
		["", ""],
		["...", "—"],
	])("%s ≠ %s", (a, b) => {
		expect(sameWord(a, b)).toBe(false);
		expect(sameWord(b, a)).toBe(false);
	});

	it("клетка `twenty one` против 21 — один верный ответ", () => {
		const result = inBoxes(["I'm", "twenty one"], "I'm 21");
		expect(isPerfect(result)).toBe(true);
	});

	it("разложенная буква — то же слово", () => {
		expect(compared("café")).toBe("café");
	});
});

describe("подсказки «A Letter» и «A Word»", () => {
	const phrase = "das Haus ist groß";
	const words = wordsOf(phrase);
	const letter = (boxes: string[]) => giveLetter(words, every(words), boxes);
	const word = (boxes: string[]) => giveWord(words, every(words), boxes);

	it.each<[string[], number, string]>([
		[["", "", "", ""], 0, "d"],
		[["da", "", "", ""], 0, "das"],
		[["das", "Hous", "", ""], 1, "Ha"],
		[["das", "haus", "", ""], 2, "i"],
		[["DAS", "", "", ""], 1, "H"],
		[["dasx", "", "", ""], 0, "das"],
	])("буква: %j", (boxes, index, text) =>
		expect(letter(boxes)).toEqual({ index, text }),
	);

	it("слово целиком", () =>
		expect(word(["das", "", "", ""])).toEqual({ index: 1, text: "Haus" }));

	it("всё верно — давать нечего", () => {
		expect(letter(["das", "Haus", "ist", "groß"])).toBeNull();
		expect(word(["das", "Haus", "ist", "gross"])).toBeNull();
	});

	it("апостроф не съедает подсказку", () => {
		expect(giveLetter(["don't"], [0], ["don"])?.text).toBe("don't");
		expect(giveLetter(["'cause"], [0], [""])?.text).toBe("'c");
	});
});

describe("спрошены не все слова", () => {
	const words = ["the", "house", "is", "big"];
	const asked = [1, 3];
	it("открытые слова в проверку и точность не входят", () => {
		const result = markAnswer(words, asked, ["the", "house", "is", "small"]);
		expect(result.words.map((w) => w.index)).toEqual([1, 3]);
		expect(accuracy(result)).toBe(0.5);
	});
	it("подсказка знает номер слова фразы", () => {
		const boxes = ["the", "house", "is", ""];
		expect(giveWord(words, asked, boxes)).toEqual({ index: 3, text: "big" });
		expect(giveLetter(words, asked, boxes)).toEqual({ index: 3, text: "b" });
	});
});
