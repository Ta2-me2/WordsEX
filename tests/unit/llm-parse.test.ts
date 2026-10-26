import { describe, expect, it } from "vitest";
import type { Cue } from "../../src/core/cues";
import { parseBatch, parsePrep } from "../../src/core/llm/parse";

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
	it("переводы и идиомы с номерами слов фразы", () => {
		const parsed = parseBatch(
			answer([
				item("1", "Ты, блин, издеваешься."),
				item("2", "Он бросил это.\nНасовсем.", [
					{ tokens: [1, 3], expr: "gave up", meaning: "бросил" },
					{ tokens: [4, 5], expr: "for good", meaning: "навсегда" },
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
						{ tokens: [4, 5], expr: "for good", meaning: "навсегда" },
					],
				},
			],
		});
	});

	it("идиома с номером вне фразы отброшена, перевод принят", () => {
		const parsed = parseBatch(
			answer([
				item("1", "Шутишь.", [
					{ tokens: [3, 4], expr: "kidding me", meaning: "шутишь" },
					{ tokens: [4, 5], expr: "me.", meaning: "?" },
					{ tokens: [-1], expr: "x", meaning: "?" },
					{ tokens: [], expr: "x", meaning: "?" },
				]),
				item("2", "Бросил."),
			]),
			batch,
		);
		expect(parsed.ok && parsed.value[0]?.idioms).toEqual([
			{ tokens: [3, 4], expr: "kidding me", meaning: "шутишь" },
		]);
	});

	it("номера идиомы — по порядку и без повторов", () => {
		const parsed = parseBatch(
			answer([
				item("1", "Шутишь.", [
					{ tokens: [4, 3, 3], expr: "kidding me", meaning: "" },
				]),
				item("2", "Бросил."),
			]),
			batch,
		);
		expect(parsed.ok && parsed.value[0]?.idioms?.[0]?.tokens).toEqual([3, 4]);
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
