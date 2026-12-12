import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { savedTokens } from "../../src/core/collection";
import { tokenize } from "../../src/core/cues";
import {
	bundleReader,
	type DictBundle,
	type DictEntry,
	lookup,
} from "../../src/core/dictionary";
import {
	type KnownPack,
	knownByLang,
	knownLemmas,
	knownOfLang,
	knownRows,
	knownTerm,
	litWords,
} from "../../src/core/known";

// Известные слова по профилю языка видео (Я7b): термины Words других языков, профили изучаемых
// языков, подсветка по языку дорожки.

const pack = (over: Partial<KnownPack> = {}): KnownPack => ({
	profiles: [
		{ id: "en", learningCode: "en", nativeCode: "ru" },
		{ id: "de", learningCode: "de", nativeCode: "ru" },
		{ id: "de-en", learningCode: "de", nativeCode: "en" },
	],
	decks: [],
	entries: [
		{ profileID: "en", term: "run" },
		{ profileID: "en", term: "give up" },
		{ profileID: "de", term: "die Zeile" },
		{ profileID: "de", term: "Haus, das" },
		{ profileID: "de", term: "machen" },
		{ profileID: "de", term: "der" },
		{ profileID: "de-en", term: "Baum" },
	],
	...over,
});

describe("knownTerm по языку (Я7b)", () => {
	it("артикль языка впереди и после запятой — не часть слова", () => {
		expect(knownTerm("die Zeile", "de")).toBe("Zeile");
		expect(knownTerm("Haus, das", "de")).toBe("Haus");
		expect(knownTerm("der Mut (смелость)", "de")).toBe("Mut");
		expect(knownTerm("el perro", "es")).toBe("perro");
		expect(knownTerm("l'homme", "fr")).toBe("homme");
		expect(knownTerm("l'", "fr")).toBe("l'");
	});

	it("выражение без артикля и слово-артикль остаются; английский — прежний", () => {
		expect(knownTerm("auf jeden Fall", "de")).toBe("auf jeden Fall");
		expect(knownTerm("die", "de")).toBe("die");
		expect(knownTerm("to give up")).toBe("give up");
		expect(knownTerm("die Zeile")).toBe("die Zeile");
		expect(knownTerm("Zeile, die")).toBe("Zeile, die");
	});
});

describe("knownByLang (Я7b)", () => {
	it("профили изучаемых языков и «Meanings in»; служебное слово своего языка — нет", () => {
		expect(knownByLang(pack(), { learnings: ["en", "de"] })).toEqual({
			en: { words: ["run"], expressions: ["give up"] },
			de: { words: ["Zeile", "Haus", "machen"], expressions: [] },
		});
		expect(knownByLang(pack(), { learnings: ["de"], native: "en" })).toEqual({
			de: { words: ["Baum"], expressions: [] },
		});
	});

	it("нет профиля немецкого — только английский, без ошибки", () => {
		const onlyEn = pack({
			profiles: [{ id: "en", learningCode: "en", nativeCode: "ru" }],
		});
		expect(knownByLang(onlyEn, { learnings: ["en", "de"] })).toEqual({
			en: { words: ["run"], expressions: ["give up"] },
		});
	});

	it("нет профиля ни одного изучаемого — прежняя ошибка", () => {
		expect(() =>
			knownByLang(pack({ profiles: [] }), { learnings: ["de", "en"] }),
		).toThrow("German → Russian profile");
		expect(() =>
			knownByLang(pack(), { learnings: ["fr"], allowEmpty: true }),
		).toThrow("French → Russian profile");
	});

	it("профили есть, слов нет: allowEmpty — пусто, без него — ошибка", () => {
		const empty = pack({ entries: [] });
		expect(knownByLang(empty, { learnings: ["de"], allowEmpty: true })).toEqual(
			{ de: { words: [], expressions: [] } },
		);
		expect(() => knownByLang(empty, { learnings: ["de"] })).toThrow(
			"no words to highlight",
		);
	});
});

describe("леммы и подсветка по языку (Я7b)", () => {
	const entry = (lemma: string): DictEntry => ({ lemma, pos: [], senses: [] });

	it("слово другого языка без статьи горит само; служебное — нет", () => {
		expect(knownLemmas("Zeile", [], "de")).toEqual(["zeile"]);
		expect(knownLemmas("gemacht", [entry("machen")], "de")).toEqual(["machen"]);
		expect(knownLemmas("der", [], "de")).toEqual(["der"]);
		expect(knownLemmas("der", [entry("der")], "de")).toEqual([]);
	});

	it("строки — с языком; на дорожке горят только свои", () => {
		const de = knownRows(
			{ words: ["Hand"], expressions: [] },
			{ Hand: [entry("hand")] },
			1,
			"de",
		);
		expect(de).toEqual([
			{
				learning: "de",
				lemma: "hand",
				term: "Hand",
				source: "words",
				importedAt: 1,
			},
		]);
		const known = [
			{ lemmas: ["hand"], learning: "de" as const },
			{ lemmas: ["run"] },
		];
		expect(knownOfLang(known, "de")).toEqual([
			{ lemmas: ["hand"], learning: "de" },
		]);
		expect(knownOfLang(known, "en")).toEqual([{ lemmas: ["run"] }]);
		expect(litWords([], knownOfLang(known, "en"))).toEqual([
			{ lemmas: ["run"] },
		]);
	});
});

// Сквозной путь на настоящем словаре de: лемма известного слова — та же, что у токена в попапе.
describe("известное немецкое слово горит в субтитрах (Я7b, словарь de)", () => {
	const reader = bundleReader(
		JSON.parse(
			gunzipSync(readFileSync("public/dictionaries/de.json.gz")).toString(),
		) as DictBundle,
	);
	const find = async (words: string[]) =>
		Object.fromEntries(
			await Promise.all(
				words.map(async (w) => [w, await lookup(reader, w, "de")] as const),
			),
		);

	it("Haus и die Zeile из Words горят в «Die Häuser haben eine Zeile.»", async () => {
		const terms = knownByLang(pack(), { learnings: ["de"] }).de;
		if (!terms) throw new Error("нет немецкого профиля");
		const rows = knownRows(
			terms,
			await find([...terms.words, ...terms.expressions]),
			1,
			"de",
		);
		const known = rows.map((row) => ({
			lemmas: [row.lemma],
			learning: row.learning,
		}));
		const tokens = tokenize("Die Häuser haben eine Zeile gemacht.");
		const found = await find(tokens.map((t) => t.text));
		const lit = savedTokens(tokens, found, litWords([], known));
		expect([...lit].sort((a, b) => a - b).map((i) => tokens[i]?.text)).toEqual([
			"Häuser",
			"Zeile",
			"gemacht",
		]);
	});
});
