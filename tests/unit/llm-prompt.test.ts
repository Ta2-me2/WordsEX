// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cleanCues } from "../../src/core/clean";
import type { Cue } from "../../src/core/cues";
import { parseTtml } from "../../src/core/formats/ttml";
import {
	asrBatchText,
	BATCH_SYSTEM,
	batchText,
	chatText,
	explainText,
	lookupText,
	prepBlock,
	prepText,
} from "../../src/core/llm/prompt";
import { neighborsOf } from "../../src/core/translation";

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

describe("lookupText и explainText", () => {
	const track = Array.from({ length: 9 }, (_, i) =>
		cue(String(i), `Line ${i}`),
	);
	const around = (id: string, n: number) => {
		const at = track.find((c) => c.id === id) as Cue;
		return { cue: at, ...neighborsOf(track, [at], n) };
	};

	it("значение в сцене: по одной соседней с каждой стороны, реплика и слово", () => {
		expect(lookupText({ ...around("4", 1), term: "Line" })).toBe(
			[
				"Context before:\nLine 3",
				"Line:\nLine 4",
				"Context after:\nLine 5",
				"Word: Line",
			].join("\n\n"),
		);
	});

	it("объяснение: ±3 соседние, без слова", () => {
		expect(explainText(around("4", 3))).toBe(
			[
				"Context before:\nLine 1\nLine 2\nLine 3",
				"Line:\nLine 4",
				"Context after:\nLine 5\nLine 6\nLine 7",
			].join("\n\n"),
		);
	});

	it("объяснение по клику: слово — последним блоком", () => {
		expect(explainText({ ...around("4", 1), term: "Line" })).toBe(
			[
				"Context before:\nLine 3",
				"Line:\nLine 4",
				"Context after:\nLine 5",
				"Clicked word: Line",
			].join("\n\n"),
		);
	});

	it("на краю дорожки соседей меньше, пустой раздел не пишется", () => {
		expect(explainText(around("0", 3))).toBe(
			["Line:\nLine 0", "Context after:\nLine 1\nLine 2\nLine 3"].join("\n\n"),
		);
	});

	const talk = [
		{ role: "assistant" as const, text: "Объяснение." },
		{ role: "user" as const, text: "А почему?" },
	];

	it("чат попапа: сцена, слово клика, разговор — как раньше", () => {
		expect(chatText({ ...around("4", 1), term: "Line", turns: talk })).toBe(
			[
				"Context before:\nLine 3",
				"Line:\nLine 4",
				"Context after:\nLine 5",
				"Clicked word: Line",
				"Conversation:\nYou: Объяснение.\nLearner: А почему?",
			].join("\n\n"),
		);
		expect(chatText({ ...around("0", 1), turns: talk })).toBe(
			[
				"Line:\nLine 0",
				"Context after:\nLine 1",
				"Conversation:\nYou: Объяснение.\nLearner: А почему?",
			].join("\n\n"),
		);
	});

	it("чат игры (Д6): отчёт — между сценой и разговором", () => {
		const dictation =
			"Dictated phrase: Line 4\nThe learner typed every word right.";
		expect(chatText({ ...around("4", 1), dictation, turns: talk })).toBe(
			[
				"Context before:\nLine 3",
				"Line:\nLine 4",
				"Context after:\nLine 5",
				`Dictation:\n${dictation}`,
				"Conversation:\nYou: Объяснение.\nLearner: А почему?",
			].join("\n\n"),
		);
	});

	it("говорящие — перед двоеточием, как в пачке", () => {
		const text = lookupText({
			cue: cue("1", "You ran it.\nI did.", ["ROSS", "JOEY"]),
			before: [],
			after: [],
			term: "ran",
		});
		expect(text).toContain("Line:\nROSS: You ran it.\nJOEY: I did.");
	});
});

describe("промпт японской пачки (Я9a)", () => {
	const cue = (id: string, text: string): Cue => ({
		id,
		startMs: 0,
		endMs: 1000,
		text,
	});

	it("ASR: слова без U+200B и без пробелов между фразами", () => {
		const text = asrBatchText(
			[
				cue("0-2", "東京\u200bに\u200b行きました"),
				cue("3-4", "いいです\u200bね"),
			],
			{ before: [cue("x", "仕事\u200bで")], after: [] },
		);
		expect(text).toContain("Translate:\n東京に行きましたいいですね");
		expect(text).toContain("Context before (do not translate):\n仕事で");
		expect(text).not.toContain("\u200b");
	});

	it("английский ASR — через пробел, как раньше", () => {
		const text = asrBatchText(
			[cue("0-1", "Hello there"), cue("2-3", "how are")],
			{
				before: [],
				after: [],
			},
		);
		expect(text).toContain("Translate:\nHello there how are");
	});
});
