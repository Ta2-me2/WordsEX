// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseTtml } from "../../src/adapters/platforms/netflix/ttml";
import { cleanCues } from "../../src/core/clean";
import { type Cue, tokenize } from "../../src/core/cues";
import {
	BATCH_SYSTEM,
	batchText,
	prepBlock,
	prepText,
} from "../../src/core/llm/prompt";

const cue = (id: string, text: string, speakers?: (string | null)[]): Cue => ({
	id,
	startMs: 0,
	endMs: 1,
	text,
	...(speakers ? { speakers } : {}),
});

describe("batchText", () => {
	it("переводимые — с id и номерами слов, соседи — без, с пометкой «не переводить»", () => {
		const text = batchText([cue("12", "You gotta be kidding me.", ["JOEY"])], {
			before: [cue("11", "Guess what?", ["ROSS"])],
			after: [cue("13", "No.")],
		});
		expect(text).toBe(
			[
				"Context before (do not translate):",
				"ROSS: Guess what?",
				"",
				"Translate:",
				"#12",
				"JOEY: You[0] gotta[1] be[2] kidding[3] me[4].",
				"",
				"Context after (do not translate):",
				"No.",
			].join("\n"),
		);
	});

	it("диалог: номера слов сквозные по строкам, говорящий у каждой строки", () => {
		const text = batchText(
			[cue("3", "Don't go.\nI'm already gone.", ["MONICA", null])],
			{ before: [], after: [] },
		);
		expect(text).toBe(
			"Translate:\n#3\nMONICA: Don't[0] go[1].\nI'm[2] already[3] gone[4].",
		);
	});

	it("на фикстуре серии: у каждой фразы ровно столько номеров, сколько слов у `tokenize`", () => {
		const cues = cleanCues(
			parseTtml(readFileSync(resolve("tests/fixtures/netflix-cc.ttml"), "utf8"))
				.cues,
		);
		expect(cues.length).toBeGreaterThan(10);
		for (const c of cues) {
			const block = batchText([c], { before: [], after: [] });
			const marks = [...block.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
			expect(marks).toEqual(tokenize(c.text).map((t) => t.i));
			// Без номеров текст фразы — тот же, что в субтитре.
			expect(block.replace(/\[\d+\]/g, "")).toContain(
				c.text.split("\n").at(-1),
			);
		}
	});
});

describe("prepText и prepBlock", () => {
	it("подготовка видит текст с говорящими, без id и номеров", () => {
		expect(
			prepText([cue("1", "Hi.", ["JOEY"]), cue("2", "Hey.\nHello.")]),
		).toBe("JOEY: Hi.\nHey.\nHello.");
	});

	it("глоссарий, пол персонажей и синопсис попадают в блок пачки", () => {
		const block = prepBlock({
			glossary: [
				{ en: "Central Perk", ru: "Центральная кофейня", note: "кафе" },
			],
			characters: [{ name: "Rachel", gender: "f" }],
			synopsis: "Рэйчел сбегает со свадьбы.",
		});
		expect(block).toContain("Synopsis: Рэйчел сбегает со свадьбы.");
		expect(block).toContain("- Central Perk — Центральная кофейня (кафе)");
		expect(block).toContain("- Rachel: f");
	});

	it("без подготовки — короткая заглушка", () => {
		expect(prepBlock(undefined)).toBe("No glossary for this episode.");
	});
});

describe("системный промпт", () => {
	it("мат и грубость сохраняются (F4 «Регистр»)", () => {
		expect(BATCH_SYSTEM).toMatch(/Profanity/);
		expect(BATCH_SYSTEM).toMatch(/Never soften, censor or skip/);
	});

	it("контекст не переводить, идиомы — номерами слов", () => {
		expect(BATCH_SYSTEM).toMatch(/never translate or return them/);
		expect(BATCH_SYSTEM).toMatch(/"tokens"/);
	});
});
