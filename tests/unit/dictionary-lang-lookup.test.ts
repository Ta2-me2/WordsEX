import { describe, expect, it } from "vitest";
import {
	bundleReader,
	type DictBundle,
	lookup,
	splits,
} from "../../src/core/dictionary";
import { ARTICLE, functionWord } from "../../src/core/function-words";

const sense = (gloss: string, ru: string[] = []) => ({ pos: "x", gloss, ru });
const entry = (gloss: string, ru: string[] = []) => ({
	pos: ["x"],
	senses: [sense(gloss, ru)],
});

const fr: DictBundle = {
	lemmas: {
		homme: entry("man", ["человек", "мужчина"]),
		"l'": entry("the"),
		"aujourd'hui": entry("today", ["сегодня"]),
		"qu'on": entry("que + on"),
		"qu'": entry("that", ["что"]),
		on: entry("one", ["мы"]),
		être: entry("to be", ["быть"]),
		ce: entry("this", ["это"]),
		dire: entry("to say", ["говорить"]),
		nous: entry("we", ["мы", "нас"]),
		aller: entry("to go", ["идти"]),
		il: entry("he", ["он"]),
	},
	forms: { est: ["être"], dites: ["dire"], va: ["aller"] },
};
const it_: DictBundle = {
	lemmas: {
		fare: entry("to do", ["делать"]),
		farlo: entry("compound of fare with lo"),
		lo: entry("it", ["его"]),
		prendere: entry("to take", ["брать"]),
		mi: entry("me", ["меня"]),
		anno: entry("year", ["год"]),
		bene: entry("well", ["хорошо"]),
		glossario: entry("glossary"),
	},
	forms: {},
};
const es: DictBundle = {
	lemmas: {
		di: entry("say", ["скажи"]),
		me: entry("me", ["мне"]),
		lo: entry("it", ["его"]),
		hacer: entry("to do", ["делать"]),
	},
	forms: {},
};
const ru: DictBundle = {
	lemmas: { дом: entry("house") },
	forms: { дома: ["дом"] },
};
const de: DictBundle = {
	lemmas: { haus: entry("house", ["дом"]), "u-bahn": entry("subway") },
	forms: { häuser: ["haus"] },
};

const lemmas = async (
	bundle: DictBundle,
	token: string,
	lang: "fr" | "it" | "es" | "ru" | "de",
) => (await lookup(bundleReader(bundle), token, lang)).map((e) => e.lemma);

describe("поиск в словаре языка (Я5b)", () => {
	it("слово и его форма, регистр и знаки — по ключу языка", async () => {
		expect(await lemmas(de, "Häuser", "de")).toEqual(["haus"]);
		expect(await lemmas(ru, "До́ма", "ru")).toEqual(["дом"]);
		expect(await lemmas(de, "qwzx", "de")).toEqual([]);
	});

	it("элизия: слово с апострофом целиком, если оно со своим русским", async () => {
		expect(await lemmas(fr, "aujourd’hui", "fr")).toEqual(["aujourd'hui"]);
	});

	it("элизия: главное слово первым, затем отрезанное", async () => {
		expect(await lemmas(fr, "L'homme", "fr")).toEqual(["homme", "l'"]);
		expect(await lemmas(it_, "dell'anno", "it")).toEqual(["anno"]);
	});

	it("элизия: статья без русского (`qu'on` — «que + on») уступает разбору", async () => {
		expect(await lemmas(fr, "qu'on", "fr")).toEqual(["on", "qu'"]);
	});

	it("дефис — по частям, вставка `-t-` не слово", async () => {
		expect(await lemmas(fr, "est-ce", "fr")).toEqual(["être", "ce"]);
		expect(await lemmas(fr, "dites-nous", "fr")).toEqual(["dire", "nous"]);
		expect(await lemmas(fr, "va-t-il", "fr")).toEqual(["aller", "il"]);
	});

	it("дефис: ничего с русским — слово целиком, если оно есть", async () => {
		expect(await lemmas(de, "U-Bahn", "de")).toEqual(["u-bahn"]);
	});

	it("глагол с местоимением: итальянский инфинитив без -e, испанский — с ударением", async () => {
		expect(await lemmas(it_, "farlo", "it")).toEqual(["fare", "lo"]);
		expect(await lemmas(it_, "prendermi", "it")).toEqual(["prendere", "mi"]);
		// Два местоимения (`me` + `lo`) — одним хвостом `melo`: находится глагол.
		expect(await lemmas(es, "dímelo", "es")).toEqual(["di"]);
		expect(await lemmas(es, "hacerlo", "es")).toEqual(["hacer", "lo"]);
	});

	it("слово с русским не разбирается: `bene` — не ben + e", async () => {
		expect(await lemmas(it_, "bene", "it")).toEqual(["bene"]);
	});

	it("ничего с русским и разбор не нашёлся — слово как есть", async () => {
		expect(await lemmas(it_, "glossario", "it")).toEqual(["glossario"]);
	});

	it("английский — прежний путь: стяжения не по другим языкам", async () => {
		expect(splits("don't", "en")).toEqual([]);
		expect(splits("l'homme", "de")).toEqual([]);
		expect(splits("farlo", "fr")).toEqual([]);
	});
});

describe("служебные слова по языкам (Я5b)", () => {
	it("артикли — пометкой", () => {
		for (const [lang, word] of [
			["de", "der"],
			["de", "einem"],
			["es", "los"],
			["fr", "les"],
			["fr", "l'"],
			["it", "gli"],
			["pt", "os"],
			["nl", "het"],
			["sv", "ett"],
			["el", "το"],
			["hu", "az"],
		] as const)
			expect(functionWord(word, lang), `${lang} ${word}`).toEqual([ARTICLE]);
	});

	it("слово с другой частой ролью — не артикль", () => {
		expect(functionWord("a", "pt")).toBeUndefined();
		expect(functionWord("o", "ro")).toBeUndefined();
	});

	it("свои переводы вместо мусора словаря", () => {
		expect(functionWord("est", "fr")).toEqual(["есть", "является"]);
		expect(functionWord("parce", "fr")).toEqual(["потому что"]);
		expect(functionWord("zu", "de")).toEqual(["к", "слишком"]);
		expect(functionWord("della", "it")).toEqual(["из", "о"]);
		expect(functionWord("del", "es")).toEqual(["из", "от"]);
	});

	it("английский — прежний список; у языка без списка служебных нет", () => {
		expect(functionWord("the")).toEqual([ARTICLE]);
		expect(functionWord("is")).toEqual(["быть", "являться"]);
		expect(functionWord("the", "de")).toBeUndefined();
		expect(functionWord("der", "en")).toBeUndefined();
		expect(functionWord("и", "ru")).toBeUndefined();
	});
});
