import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	bundleReader,
	type DictBundle,
	type DictEntry,
	lookup,
} from "../../src/core/dictionary";
import type { TranslatorPack } from "../../src/core/ports";
import { MAX_WORDS, translateWord, wordCard } from "../../src/core/word-card";
import { ensureDictionary } from "../../src/db/dictionary";
import { openDb, type WordsDb } from "../../src/db/schema";
import { lookupWords } from "../../src/db/serve";
import { createCollector } from "../../tools/build-dictionary/build";

const sample = (): DictBundle => {
	const collector = createCollector();
	for (const line of readFileSync("tests/fixtures/kaikki-sample.jsonl", "utf8")
		.split("\n")
		.filter(Boolean))
		collector.add(JSON.parse(line));
	return collector.finish();
};

const reader = bundleReader(sample());
const cardOf = async (token: string) =>
	wordCard(token, await lookup(reader, token));

describe("словосочетание → карточка", () => {
	it("gave up → переводы статьи give up", async () => {
		const card = await cardOf("gave up");
		expect(card.kind).toBe("words");
		if (card.kind === "words") {
			expect(card.words.length).toBeGreaterThanOrEqual(1);
			expect(card.words.length).toBeLessThanOrEqual(MAX_WORDS);
		}
	});
});

describe("токен → лемма → статья → карточка", () => {
	it("ran → run: 1–3 перевода, первый перевод каждого значения", async () => {
		expect(await cardOf("ran")).toEqual({
			kind: "words",
			word: "ran",
			words: ["бегать", "бег", "руководить"],
		});
	});

	it("gave → give: значение одно — его переводы", async () => {
		expect(await cardOf("Gave")).toEqual({
			kind: "words",
			word: "Gave",
			words: ["давать", "дать"],
		});
	});

	it("left → left и leave: переводы обеих статей вперемешку", async () => {
		expect(await cardOf("left")).toMatchObject({ words: ["левый", "уходить"] });
	});

	it("неизвестное слово → unknown, перевод даст переводчик", async () => {
		expect(await cardOf("tyler")).toEqual({ kind: "unknown", word: "tyler" });
	});

	it("статья без значений — тоже unknown", () => {
		expect(
			wordCard("go", [{ lemma: "go", pos: ["verb"], senses: [] }]),
		).toEqual({ kind: "unknown", word: "go" });
	});
});

describe("отбор переводов", () => {
	const entry = (...senses: string[][]): DictEntry => ({
		lemma: "x",
		pos: ["verb"],
		senses: senses.map((ru) => ({ pos: "verb", gloss: "", ru })),
	});
	const words = (...senses: string[][]) => {
		const card = wordCard("x", [entry(...senses)]);
		return card.kind === "words" ? card.words : [];
	};

	it("видовые пары и однокоренные — одно слово, не больше трёх", () => {
		expect(
			words(
				["допускать", "допустить"],
				["допускать", "разрешать"],
				["принимать", "принять"],
				["впускать"],
				["признавать"],
			),
		).toEqual(["допускать", "принимать", "впускать"]);
		expect(words(["а"], ["б"], ["в"], ["г"])).toHaveLength(MAX_WORDS);
	});

	it("короткие слова склеиваются только при полном совпадении", () => {
		expect(words(["ай", "и"], ["я", "аз"])).toEqual(["ай", "я", "и"]);
	});

	it("обороты и имена — только если больше нечего", () => {
		expect(words(["поставить в тупик"], ["Уиллом"], ["озадачить"])).toEqual([
			"озадачить",
		]);
		expect(words(["поставить в тупик"])).toEqual(["поставить в тупик"]);
	});
});

describe("служебные слова — свои переводы, не словарные", () => {
	const rubbish: DictEntry[] = [
		{
			lemma: "are",
			pos: ["noun"],
			senses: [{ pos: "noun", gloss: "unit of area", ru: ["ар"] }],
		},
	];

	it("артикль — пометка, а не буквы «а, в, г»", () => {
		expect(wordCard("A", rubbish)).toEqual({
			kind: "note",
			word: "A",
			note: "артикль",
		});
		expect(wordCard("the", [])).toMatchObject({ kind: "note" });
	});

	it("are → быть, а не «ар»; стяжения и апостроф", () => {
		expect(wordCard("are", rubbish)).toEqual({
			kind: "words",
			word: "are",
			words: ["быть", "являться"],
		});
		expect(wordCard("Don’t", [])).toMatchObject({ words: ["не"] });
		expect(wordCard("to", [])).toMatchObject({ words: ["к", "чтобы", "в"] });
	});

	it("обычные слова — из словаря", async () => {
		expect(await cardOf("ran")).toMatchObject({
			kind: "words",
			words: ["бегать", "бег", "руководить"],
		});
	});
});

describe("статьи реплики одним запросом к фону", () => {
	let db: WordsDb;
	beforeEach(async () => {
		db = openDb(`word-card-${Math.random()}`);
		await ensureDictionary(db, "v1", async () => sample());
	});
	afterEach(() => db.delete());

	it("каждое слово как в реплике → его статьи, повторы — один раз", async () => {
		const found = await lookupWords(db, ["Ran", "left", "tyler", "Ran"]);
		expect(Object.keys(found)).toEqual(["Ran", "left", "tyler"]);
		expect(found.Ran?.map((e) => e.lemma)).toEqual(["run"]);
		expect(found.left?.map((e) => e.lemma)).toEqual(["left", "leave"]);
		expect(found.tyler).toEqual([]);
	});
});

describe("строка переводчика для слова без статьи", () => {
	const EN_RU = { from: "en", to: "ru" } as const;
	const pack = (
		availability: "available" | "downloadable",
	): TranslatorPack => ({
		availability: async () => availability,
		install: () => Promise.reject(new Error("без жеста")),
		open: async (pair) => ({
			info: {
				provider: "chrome",
				model: `${pair.from}-${pair.to}`,
				promptVersion: 1,
				kind: "local",
			},
			translateBatch: async (cues) => ({
				items: cues.map((cue) => ({
					id: cue.id,
					ru: `${pair.to}: ${cue.text}`,
				})),
			}),
		}),
	});

	it("пакет скачан — переводит слово", async () => {
		expect(await translateWord(pack("available"))("Tyler", EN_RU)).toBe(
			"ru: Tyler",
		);
	});

	it("пакета нет — null, скачивание не начинается", async () => {
		expect(
			await translateWord(pack("downloadable"))("Tyler", EN_RU),
		).toBeNull();
	});

	it("по паре дорожки и значений (Я3): немецкое слово — de→en", async () => {
		const p = pack("available");
		const open = vi.spyOn(p, "open");
		expect(await translateWord(p)("Haus", { from: "de", to: "en" })).toBe(
			"en: Haus",
		);
		expect(open).toHaveBeenCalledWith({ from: "de", to: "en" });
	});
});
