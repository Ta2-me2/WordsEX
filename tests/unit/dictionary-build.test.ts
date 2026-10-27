import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	createCollector,
	MAX_RU,
	MAX_SENSES,
	plainRu,
	russianWord,
	type WiktEntry,
} from "../../tools/build-dictionary/build";

const sample = (): WiktEntry[] =>
	readFileSync("tests/fixtures/kaikki-sample.jsonl", "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));

const build = (entries = sample()) => {
	const collector = createCollector();
	for (const entry of entries) collector.add(entry);
	return collector.finish();
};

describe("сборка словаря", () => {
	it("берёт только английские статьи с русскими переводами", () => {
		const { lemmas } = build();
		expect(Object.keys(lemmas)).toEqual([
			"a",
			"free",
			"give",
			"give up",
			"i",
			"leave",
			"left",
			"run",
			"would",
		]);
	});

	it("формы: из таблицы леммы и из статьи-формы", () => {
		const { forms } = build();
		expect(forms.ran).toEqual(["run"]);
		expect(forms.runs).toEqual(["run"]);
		expect(forms.running).toEqual(["run"]);
		expect(forms.gave).toEqual(["give"]);
		expect(forms.given).toEqual(["give"]);
		expect(forms.left).toEqual(["leave"]);
		expect(forms["gave up"]).toEqual(["give up"]);
		expect(forms.freer).toEqual(["free"]);
	});

	it("не берёт диалект, служебные строки, описательную степень и форму, равную лемме", () => {
		const { forms } = build();
		expect(forms.rin).toBeUndefined();
		expect(forms["en-verb"]).toBeUndefined();
		expect(forms["more free"]).toBeUndefined();
		expect(forms.run).toBeUndefined();
		// Произносительное написание `free` → three — не форма.
		expect(Object.values(forms).flat()).not.toContain("three");
	});

	it("статья без русского перевода не даёт ни леммы, ни форм", () => {
		const { lemmas, forms } = build();
		expect(lemmas.schadenfreude).toBeUndefined();
		expect(forms.schadenfreudes).toBeUndefined();
		expect(lemmas["-ing"]).toBeUndefined();
	});

	it("форма, пришедшая раньше леммы, не теряется", () => {
		const entries = sample();
		const ran = entries.find((e) => e.word === "ran") as WiktEntry;
		const { forms } = build([ran, ...entries.filter((e) => e !== ran)]);
		expect(forms.ran).toEqual(["run"]);
	});

	it("части речи сливаются, IPA — американское, переводы без ударений и повторов", () => {
		const { lemmas } = build();
		expect(lemmas.run).toEqual({
			ipa: "/ɹʌn/",
			pos: ["verb", "noun"],
			senses: [
				{ pos: "verb", gloss: "to move swiftly", ru: ["бегать", "бежать"] },
				{ pos: "noun", gloss: "act of running", ru: ["бег"] },
				{ pos: "verb", gloss: "to manage", ru: ["руководить"] },
			],
		});
		expect(lemmas.give?.ipa).toBe("/ɡɪv/");
		expect(lemmas.i?.senses[0]?.ru).toEqual(["я"]);
	});

	it("ударения убираются, ё остаётся буквой", () => {
		expect(plainRu("слова́рь")).toBe("словарь");
		expect(plainRu("ещё")).toBe("ещё");
		expect(plainRu("ёж")).toBe("ёж");
	});

	it(`не больше ${MAX_SENSES} значений и ${MAX_RU} слов в значении`, () => {
		const translations = Array.from({ length: 12 }, (_, i) =>
			Array.from({ length: 6 }, (_, j) => ({
				lang_code: "ru",
				sense: `sense ${i}`,
				word: `слово${i}-${j}`,
			})),
		).flat();
		const { lemmas } = build([
			{ word: "set", lang_code: "en", pos: "verb", translations },
		]);
		expect(lemmas.set?.senses).toHaveLength(MAX_SENSES);
		expect(lemmas.set?.senses[0]?.ru).toHaveLength(MAX_RU);
	});

	it("мусор таблицы переводов отсеян: латиница, куски примеров, суффиксы", () => {
		const { lemmas } = build();
		// «Выключите, …, телевизор.» — пример, разрезанный по запятым: значение уходит целиком.
		expect(lemmas.would?.senses).toEqual([
			{ pos: "verb", gloss: "expressing a wish", ru: ["бы"] },
		]);
		// У to в фикстуре — только суффиксы: статьи нет вовсе.
		expect(lemmas.to).toBeUndefined();
		expect(russianWord("поставить в тупик")).toBe(true);
		expect(russianWord("что скоро вернется.")).toBe(false);
		expect(russianWord("We sat on the bench")).toBe(false);
		expect(russianWord("-ать")).toBe(false);
	});

	it("значения-буквы и символы не попадают: у a остаётся предлог «в, по»", () => {
		const { lemmas } = build();
		expect(lemmas.a).toEqual({
			pos: ["prep"],
			senses: [
				{ pos: "prep", gloss: "per; each (time unit)", ru: ["в", "по"] },
			],
		});
	});
});
