import { describe, expect, it } from "vitest";
import type { Cue } from "../../src/core/cues";
import {
	locateExpr,
	parseAsrBatch,
	parseBatch,
	parseLookup,
	parsePrep,
} from "../../src/core/llm/parse";

const cue = (id: string, text: string): Cue => ({
	id,
	startMs: 0,
	endMs: 1,
	text,
});

const batch = [
	cue("1", "You gotta be kidding me."),
	cue("2", "He gave it up.\nFor good."),
];

const item = (id: string, ru: string, idioms: unknown[] = []) => ({
	id,
	ru,
	idioms,
});

const answer = (items: unknown[]) => JSON.stringify({ items });

describe("parseBatch: валидный ответ", () => {
	it("буквальный «\\n» в переводе диалога — перенос строки", () => {
		const parsed = parseBatch(
			answer([
				item("1", "Сэр! Я нашёл это.\\nЧего не открываешь?"),
				item("2", "Раз. \\\\n Два."),
			]),
			batch,
		);
		expect(parsed.ok && parsed.value.map((i) => i.ru)).toEqual([
			"Сэр! Я нашёл это.\nЧего не открываешь?",
			"Раз.\nДва.",
		]);
	});

	it("переводы и идиомы; номера слов — по `tokenize` реплики", () => {
		const parsed = parseBatch(
			answer([
				item("1", "Ты, блин, издеваешься."),
				item("2", "Он бросил это.\nНасовсем.", [
					{ expr: "gave up", meaning: "бросил" },
					{ expr: "For good", meaning: "навсегда" },
				]),
			]),
			batch,
		);
		expect(parsed).toEqual({
			ok: true,
			value: [
				{ id: "1", ru: "Ты, блин, издеваешься.", idioms: [] },
				{
					id: "2",
					ru: "Он бросил это.\nНасовсем.",
					idioms: [
						{ tokens: [1, 3], expr: "gave up", meaning: "бросил" },
						{ tokens: [4, 5], expr: "For good", meaning: "навсегда" },
					],
				},
			],
		});
	});

	it("номера слов идиомы ищет расширение: регистр и апостроф не важны", () => {
		const parsed = parseBatch(
			answer([
				item("1", "Шутишь.", [{ expr: "Kidding me", meaning: "шутишь" }]),
				item("2", "Бросил.", [{ expr: "he gave up", meaning: "бросил" }]),
			]),
			batch,
		);
		expect(parsed.ok && parsed.value.map((i) => i.idioms)).toEqual([
			[{ tokens: [3, 4], expr: "Kidding me", meaning: "шутишь" }],
			[{ tokens: [0, 1, 3], expr: "he gave up", meaning: "бросил" }],
		]);
	});

	it("идиому, которой нет в реплике, отбрасываем, перевод принят", () => {
		const parsed = parseBatch(
			answer([
				item("1", "Шутишь.", [
					{ expr: "pull my leg", meaning: "?" },
					{ expr: "me kidding", meaning: "порядок не тот" },
					{ expr: "", meaning: "?" },
					{ expr: "kidding me", meaning: "шутишь" },
				]),
				item("2", "Бросил."),
			]),
			batch,
		);
		expect(parsed.ok && parsed.value[0]?.idioms).toEqual([
			{ tokens: [3, 4], expr: "kidding me", meaning: "шутишь" },
		]);
	});

	it("id с «#» из разметки промпта — тот же id (живой прогон 7b)", () => {
		const parsed = parseBatch(
			answer([item("#1", "А"), item(" #2 ", "Б")]),
			batch,
		);
		expect(parsed.ok && parsed.value.map((i) => i.id)).toEqual(["1", "2"]);
	});

	it("порядок фраз в ответе не важен", () => {
		expect(parseBatch(answer([item("2", "Б"), item("1", "А")]), batch).ok).toBe(
			true,
		);
	});
});

describe("parseBatch: невалидный ответ", () => {
	const cases: [string, string][] = [
		["мусор вместо JSON", "Sure! Here is the translation:"],
		["оборванный JSON", '{"items":[{"id":"1","ru":"А'],
		["не по схеме", JSON.stringify({ items: [{ id: 1, ru: "А" }] })],
		["без items", JSON.stringify([item("1", "А")])],
		["чужой id", answer([item("1", "А"), item("2", "Б"), item("9", "?")])],
		["дубль id", answer([item("1", "А"), item("1", "А"), item("2", "Б")])],
		["пустой перевод", answer([item("1", "  "), item("2", "Б")])],
		["нет фразы", answer([item("1", "А")])],
	];
	it.each(cases)("%s", (_, text) => {
		const parsed = parseBatch(text, batch);
		expect(parsed.ok).toBe(false);
		expect(!parsed.ok && parsed.reason).toBeTruthy();
	});
});

describe("parsePrep", () => {
	it("валидная подготовка", () => {
		const prep = {
			glossary: [
				{ en: "Joey", ru: "Джоуи" },
				{ en: "Central Perk", ru: "Сентрал Перк", note: "кафе" },
			],
			characters: [{ name: "Joey", gender: "m" }],
			synopsis: "Друзья в кафе.",
		};
		expect(parsePrep(JSON.stringify(prep))).toEqual({ ok: true, value: prep });
	});

	it("пол вне m/f/unknown — невалидно", () => {
		expect(
			parsePrep(
				JSON.stringify({
					glossary: [],
					characters: [{ name: "Joey", gender: "male" }],
					synopsis: "",
				}),
			).ok,
		).toBe(false);
	});

	it("мусор — невалидно", () => {
		expect(parsePrep("nope").ok).toBe(false);
	});
});

describe("locateExpr", () => {
	it.each<[string, string, string, number[] | null]>([
		["подряд", "You gotta be kidding me.", "kidding me", [3, 4]],
		["с разрывом", "He gave it all up.", "gave up", [1, 4]],
		["самое плотное вхождение", "Up, up, give it up now.", "give up", [2, 4]],
		["апостроф ’ и '", "We’re scrollin' 'im.", "we're scrollin'", [0, 1]],
		[
			"разрыв больше 4 слов — нет",
			"Give me one two three four five up",
			"give up",
			null,
		],
		["слова нет — нет", "You gotta be kidding me.", "pull my leg", null],
		["пустое выражение — нет", "Hi.", "...", null],
	])("%s", (_, text, expr, tokens) => {
		expect(locateExpr(text, expr)).toEqual(tokens);
	});
});

describe("parseAsrBatch: потолок фразы", () => {
	const words = Array.from({ length: 30 }, (_, k) => `w${k}`);
	const stream: Cue = {
		id: "100-129",
		startMs: 0,
		endMs: 1,
		text: words.join(" "),
	};
	const answer = (text: string) =>
		JSON.stringify({ phrases: [{ text, ru: "перевод", idioms: [] }] });

	it("фраза длиннее 25 слов делится по запятой, перевод один на части", () => {
		const text = `${words.slice(0, 12).join(" ")}, ${words.slice(12).join(" ")}.`;
		const parsed = parseAsrBatch(answer(text), [stream]);
		if (!parsed.ok) throw new Error(parsed.reason);
		expect(parsed.value.map((item) => item.id)).toEqual(["100-111", "112-129"]);
		expect(parsed.value[0]?.en).toBe(`${words.slice(0, 12).join(" ")},`);
		expect(parsed.value[1]?.en).toBe(`${words.slice(12).join(" ")}.`);
		expect(parsed.value.map((item) => item.ru)).toEqual(["перевод", "перевод"]);
	});

	it("идиома остаётся у той части, где её слова", () => {
		const text = `${words.slice(0, 12).join(" ")}, ${words.slice(12).join(" ")}.`;
		const parsed = parseAsrBatch(
			JSON.stringify({
				phrases: [
					{
						text,
						ru: "перевод",
						idioms: [{ expr: "w20 w21", meaning: "значение" }],
					},
				],
			}),
			[stream],
		);
		if (!parsed.ok) throw new Error(parsed.reason);
		expect(parsed.value[0]?.idioms).toEqual([]);
		expect(parsed.value[1]?.idioms).toHaveLength(1);
	});
});

describe("parseLookup", () => {
	it("форма и значение без пробелов по краям", () => {
		expect(
			parseLookup(JSON.stringify({ lemma: " run ", meaning: " руководить " })),
		).toEqual({ ok: true, value: { lemma: "run", meaning: "руководить" } });
	});

	it.each([
		["пустое значение", JSON.stringify({ lemma: "run", meaning: "  " })],
		["пустая форма", JSON.stringify({ lemma: " ", meaning: "руководить" })],
		["нет формы", JSON.stringify({ meaning: "руководить" })],
		["не JSON", "руководил"],
		["не по схеме", JSON.stringify({ text: "руководил" })],
	])("%s — не годен", (_, text) => {
		expect(parseLookup(text).ok).toBe(false);
	});
});
