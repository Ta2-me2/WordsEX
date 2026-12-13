// Словари японского, китайского и тайского (Я9b, DECISIONS п. 290): свои статьи в виде kaikki.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { LangCode } from "../../src/core/languages";
import {
	createLangCollector,
	type LangWiktEntry,
	rubyReading,
} from "../../tools/build-dictionary/langs";

const entries = (): LangWiktEntry[] =>
	readFileSync("tests/fixtures/kaikki-cjk.jsonl", "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));

const bundle = (lang: LangCode, list = entries()) => {
	const collector = createLangCollector(["ja", "zh", "th"]);
	for (const entry of list) collector.add(entry);
	const out = collector.finish().get(lang)?.bundle;
	if (!out) throw new Error(`нет словаря ${lang}`);
	return out;
};

describe("японский словарь (Я9b)", () => {
	it("канная статья со значениями «飲む, 呑む: …» → лемма — первая запись иероглифами, чтение каной, русские слова", () => {
		const { lemmas } = bundle("ja");
		expect(lemmas["飲む"]).toEqual({
			read: "のむ",
			pos: ["verb"],
			senses: [
				{ pos: "verb", gloss: "to drink, to swallow", ru: ["пить"] },
				{ pos: "verb", gloss: "to accept (a demand)", ru: [] },
			],
		});
		expect(lemmas["のむ"]).toBeUndefined();
		// Вторая запись значения — форма первой, не своя лемма.
		expect(lemmas["呑む"]).toBeUndefined();
		expect(bundle("ja").forms["呑む"]).toEqual(["飲む"]);
	});

	it("формы: кана, вежливые и иероглифами ведут к 飲む; ромадзи, классическая таблица и ссылка иероглифов на кану — нет", () => {
		const { forms } = bundle("ja");
		for (const form of [
			"のむ",
			"のみ",
			"のんだ",
			"のみます",
			"飲みました",
			"飲んで",
		])
			expect(forms[form], form).toEqual(["飲む"]);
		for (const form of ["nomu", "nomimasu", "のみき", "飲む"])
			expect(forms[form], form).toBeUndefined();
	});

	it("статья иероглифами: чтение по ruby, части речи вместе, формы без канонической записи", () => {
		const { lemmas, forms } = bundle("ja");
		expect(lemmas["勉強"]).toMatchObject({
			read: "べんきょう",
			pos: ["noun", "verb"],
		});
		expect(lemmas["勉強"]?.senses[0]?.ru).toEqual(["учиться", "изучать"]);
		expect(lemmas["勉強"]?.ipa).toBeUndefined();
		expect(forms["勉強して"]).toEqual(["勉強"]);
		expect(forms["べんきょう"]).toEqual(["勉強"]);
		expect(forms["勉強する"]).toBeUndefined();
		expect(forms["べんきやう"]).toBeUndefined();
		expect(lemmas["食べる"]?.read).toBe("たべる");
		expect(forms["食べた"]).toEqual(["食べる"]);
	});

	it("кана без иероглифов — лемма без чтения; отдельный иероглиф (`character`) не берётся", () => {
		const { lemmas } = bundle("ja");
		expect(lemmas["いい"]).toBeDefined();
		expect(lemmas["いい"]?.read).toBeUndefined();
		expect(lemmas["字"]).toBeUndefined();
	});

	it("чтение по ruby: кана между иероглифами остаётся, не кана в итоге — нет чтения", () => {
		expect(
			rubyReading("勉強", [
				["勉", "べん"],
				["強", "きょう"],
			]),
		).toBe("べんきょう");
		expect(rubyReading("食べる", [["食", "た"]])).toBe("たべる");
		expect(rubyReading("見る", [["見", "mi"]])).toBeUndefined();
		expect(rubyReading("見る", undefined)).toBeUndefined();
	});
});

describe("китайский словарь (Я9b)", () => {
	it("лемма традиционным письмом, упрощённая запись — поле и форма, пиньинь, значения диалектов отброшены", () => {
		const { lemmas, forms } = bundle("zh");
		expect(lemmas["學習"]).toEqual({
			read: "xuéxí",
			simp: "学习",
			pos: ["verb"],
			senses: [
				{
					pos: "verb",
					gloss: "to study; to learn",
					ru: ["учиться", "изучать"],
				},
			],
		});
		expect(forms["学习"]).toEqual(["學習"]);
	});

	it("упрощённый иероглиф без значений (`character` со ссылкой) — форма, а не пустая статья", () => {
		const { lemmas, forms } = bundle("zh");
		expect(forms["说"]).toEqual(["說"]);
		expect(lemmas["说"]).toBeUndefined();
		expect(lemmas["說"]?.senses[0]?.ru).toEqual(["говорить"]);
	});

	it("упрощённая запись ведёт и к статье без русских слов: это то же слово, а не форма", () => {
		const { lemmas, forms } = bundle("zh");
		expect(lemmas["個"]?.senses[0]?.ru).toEqual([]);
		expect(forms["个"]).toEqual(["個"]);
	});

	it("`嗎`: упрощённый вариант `么` — не его запись, пиньинь без скобок, значения путунхуа", () => {
		const { lemmas } = bundle("zh");
		expect(lemmas["嗎"]?.simp).toBeUndefined();
		expect(lemmas["嗎"]?.read).toBe("ma");
		expect(lemmas["嗎"]?.senses.map((s) => s.gloss)).toEqual([
			"Final interrogative particle.",
		]);
	});

	it("русские слова — из переводов путунхуа (`cmn` и `zh`), «學校 /学校» — обеими записями; хоккиен и кантонский — нет", () => {
		const { lemmas } = bundle("zh");
		expect(lemmas["學校"]?.senses).toEqual([
			{ pos: "noun", gloss: "school", ru: ["школа"] },
		]);
		expect(lemmas["飲"]?.senses[0]?.ru).toEqual([]);
		// У `啉` только значение хоккиен — статьи нет.
		expect(lemmas["啉"]).toBeUndefined();
	});
});

describe("тайский словарь (Я9b)", () => {
	it("как языки Я5: IPA, русские слова, ромадзи — не форма", () => {
		const { lemmas, forms } = bundle("th");
		expect(lemmas["ดื่ม"]).toEqual({
			ipa: "/dɯːm˨˩/",
			pos: ["verb"],
			senses: [{ pos: "verb", gloss: "to drink", ru: ["пить"] }],
		});
		expect(forms).toEqual({});
	});
});
