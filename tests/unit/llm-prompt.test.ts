// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseTtml } from "../../src/adapters/platforms/netflix/ttml";
import { cleanCues } from "../../src/core/clean";
import type { Cue } from "../../src/core/cues";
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
	it("переводимые — с id, соседи — без, с пометкой «не переводить»", () => {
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
				"JOEY: You gotta be kidding me.",
				"",
				"Context after (do not translate):",
				"No.",
			].join("\n"),
		);
	});

	it("диалог: говорящий у каждой строки", () => {
		const text = batchText(
			[cue("3", "Don't go.\nI'm already gone.", ["MONICA", null])],
			{ before: [], after: [] },
		);
		expect(text).toBe("Translate:\n#3\nMONICA: Don't go.\nI'm already gone.");
	});

	it("на фикстуре серии: текст фразы уходит без номеров слов (живой прогон 7b)", () => {
		const cues = cleanCues(
			parseTtml(readFileSync(resolve("tests/fixtures/netflix-cc.ttml"), "utf8"))
				.cues,
		);
		expect(cues.length).toBeGreaterThan(10);
		for (const c of cues) {
			const block = batchText([c], { before: [], after: [] });
			expect(block).not.toMatch(/\[\d+\]/);
			expect(block).toContain(c.text.split("\n").at(-1));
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

	it("контекст не переводить, идиомы — словами из субтитра, без номеров", () => {
		expect(BATCH_SYSTEM).toMatch(/never translate or return them/);
		expect(BATCH_SYSTEM).toMatch(/exactly as they are written in the subtitle/);
		expect(BATCH_SYSTEM).not.toMatch(/"tokens"/);
	});

	it("только русский; диалог не склеивать (живой прогон 7b)", () => {
		expect(BATCH_SYSTEM).toMatch(/Russian only/);
		expect(BATCH_SYSTEM).toMatch(/Never merge the lines of a dialogue/);
	});
});
