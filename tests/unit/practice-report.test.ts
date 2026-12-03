import { describe, expect, it } from "vitest";
import { markAnswer, wordsOf } from "../../src/core/practice/marking";
import { dictationReport } from "../../src/core/practice/report";

// Случаи Words: DictationChecks.swift, раздел «Asking a model».

const PHRASE = "The café is big";
const WORDS = wordsOf(PHRASE);
const ALL = WORDS.map((_, i) => i);
const NONE = { revealed: false, forgiven: false };
const report = (
	boxes: string[],
	flags = NONE,
	asked: readonly number[] = ALL,
	text = PHRASE,
) => dictationReport(text, markAnswer(WORDS, asked, boxes), flags);

describe("dictationReport", () => {
	const wrong = report(["the", "cafe", "", "bag"]);

	it("начинается с фразы", () => {
		expect(wrong.split("\n")[0]).toBe(`Dictated phrase: ${PHRASE}`);
	});

	it("неверное, пропущенное и почти верное — своими строками", () => {
		expect(wrong.split("\n")).toEqual([
			`Dictated phrase: ${PHRASE}`,
			"Compared word by word:",
			"- expected “café”, typed “cafe”: only the spelling differs",
			"- expected “is”, typed nothing",
			"- expected “big”, typed “bag”",
		]);
	});

	it("верные слова не перечислены", () => {
		expect(wrong).not.toContain("expected “The”");
	});

	it("лишние слова названы", () => {
		// Лишнее — написанное в последней клетке после конца фразы.
		expect(report(["the", "café", "is", "big and so"])).toContain(
			"- words typed after the end: and so",
		);
	});

	it("Half: только спрошенные слова", () => {
		const half = report(["The", "x", "is", "y"], NONE, [1, 3]);
		expect(half).toContain("expected “café”, typed “x”");
		expect(half).toContain("expected “big”, typed “y”");
		expect(half).not.toContain("expected “is”");
		expect(half).not.toContain("expected “The”");
	});

	it("всё верно — так и сказано, без сравнения", () => {
		expect(report(["the", "café", "is", "big"]).split("\n")).toEqual([
			`Dictated phrase: ${PHRASE}`,
			"The learner typed every word right.",
		]);
	});

	it("Show me — фраза и просьба показать, без сравнения", () => {
		expect(
			report(["", "", "", ""], { revealed: true, forgiven: false }).split("\n"),
		).toEqual([
			`Dictated phrase: ${PHRASE}`,
			"The learner could not catch it and asked to see the answer.",
		]);
	});

	it("«I was right» — последней строкой", () => {
		const lines = report(["the", "cafe", "is", "bag"], {
			revealed: false,
			forgiven: true,
		}).split("\n");
		expect(lines.at(-1)).toBe(
			"The learner says the captions are wrong and what they typed is right.",
		);
		expect(lines).toContain("- expected “big”, typed “bag”");
	});

	it("перевод строки во фразе — пробел", () => {
		const text = "The café\nis big";
		expect(report(["the", "café", "is", "bag"], NONE, ALL, text)).toContain(
			"Dictated phrase: The café is big\n",
		);
	});
});
