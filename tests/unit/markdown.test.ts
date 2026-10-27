import { describe, expect, it } from "vitest";
import { parseInline } from "../../src/core/overlay/markdown";

describe("parseInline: строчный Markdown объяснения", () => {
	it("жирный, курсив и код", () => {
		expect(
			parseInline("Здесь **power** — «питать», *would* и `x` тоже."),
		).toEqual([
			{ kind: "text", text: "Здесь " },
			{ kind: "bold", text: "power" },
			{ kind: "text", text: " — «питать», " },
			{ kind: "italic", text: "would" },
			{ kind: "text", text: " и " },
			{ kind: "code", text: "x" },
			{ kind: "text", text: " тоже." },
		]);
	});

	it("несколько слов в выделении и подчёркивание как курсив", () => {
		expect(parseInline("**about this big** и _gonna_")).toEqual([
			{ kind: "bold", text: "about this big" },
			{ kind: "text", text: " и " },
			{ kind: "italic", text: "gonna" },
		]);
	});

	it("незакрытая разметка посреди потока — текстом", () => {
		expect(parseInline("Здесь **pow")).toEqual([
			{ kind: "text", text: "Здесь **pow" },
		]);
	});

	it("подчёркивание внутри слова и одиночные звёздочки — не разметка", () => {
		expect(parseInline("snake_case_name и 2 * 3 = 6")).toEqual([
			{ kind: "text", text: "snake_case_name и 2 * 3 = 6" },
		]);
	});

	it("HTML из ответа остаётся текстом", () => {
		expect(parseInline("<b>x</b>")).toEqual([
			{ kind: "text", text: "<b>x</b>" },
		]);
	});
});
