import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
	bundleReader,
	type DictBundle,
	type DictEntry,
	lookup,
} from "../../src/core/dictionary";
import type { LangCode } from "../../src/core/languages";
import { lemmaLine, wordCard } from "../../src/core/word-card";

// Карточка попапа по словарю языка дорожки (Я6b): настоящие словари из `public/dictionaries`.

const readers = new Map<LangCode, ReturnType<typeof bundleReader>>();
function readerOf(lang: LangCode) {
	let reader = readers.get(lang);
	if (!reader) {
		const file = readFileSync(`public/dictionaries/${lang}.json.gz`);
		reader = bundleReader(
			JSON.parse(gunzipSync(file).toString()) as DictBundle,
		);
		readers.set(lang, reader);
	}
	return reader;
}

async function card(lang: LangCode, word: string, meanings: LangCode = "ru") {
	return wordCard(
		word,
		await lookup(readerOf(lang), word, lang),
		meanings,
		lang,
	);
}

async function line(lang: LangCode, word: string) {
	return lemmaLine(word, await lookup(readerOf(lang), word, lang), lang);
}

describe("карточка немецкого слова (Я6b)", () => {
	it("Zeile → «die Zeile» и русские слова", async () => {
		expect(await card("de", "Zeile")).toEqual({
			kind: "words",
			word: "Zeile",
			words: ["строка", "массив", "строчка"],
			lemma: "die Zeile",
		});
	});

	it("ist → «sein», «быть»", async () => {
		expect(await card("de", "ist")).toMatchObject({
			kind: "words",
			lemma: "sein",
			words: expect.arrayContaining(["быть"]),
		});
	});

	it("служебные слова — свои переводы, без строки леммы; артикль — пометка", async () => {
		expect(await card("de", "ich")).toEqual({
			kind: "words",
			word: "ich",
			words: ["я"],
		});
		expect(await card("de", "Mir")).toEqual({
			kind: "words",
			word: "Mir",
			words: ["мне"],
		});
		expect(await card("de", "der")).toEqual({
			kind: "note",
			word: "der",
			note: "артикль",
		});
	});

	it("значения по-английски — английское значение статьи, строка леммы та же", async () => {
		expect(await card("de", "Zeile", "en")).toMatchObject({
			kind: "words",
			words: expect.arrayContaining(["in a text or table"]),
			lemma: "die Zeile",
		});
		expect(await card("de", "der", "en")).toMatchObject({
			kind: "note",
			note: "article",
		});
	});

	it("другой язык значений — строка переводчика (unknown), строка леммы — есть", async () => {
		expect(await card("de", "Zeile", "fr")).toEqual({
			kind: "unknown",
			word: "Zeile",
			lemma: "die Zeile",
		});
		expect(await card("de", "der", "fr")).toMatchObject({ kind: "note" });
	});

	it("слова нет в словаре — unknown без строки леммы", async () => {
		expect(await card("de", "Freizeitaktivitäten")).toEqual({
			kind: "unknown",
			word: "Freizeitaktivitäten",
		});
	});
});

describe("строка начальной формы (Я6b)", () => {
	it("немецкий: форма → лемма, существительное — с артиклем; несколько родов — через /", async () => {
		expect(await line("de", "ging")).toBe("gehen");
		expect(await line("de", "Zeilen")).toBe("die Zeile");
		expect(await line("de", "Haus")).toBe("das Haus");
		expect(await line("de", "Teil")).toBe("der/das Teil");
		// Одна статья на «Licht» и «licht», без `head`: существительное — с заглавной.
		expect(await line("de", "Licht")).toBe("das Licht");
		// Лемма — само слово, рода нет: строка ничего не добавит.
		expect(await line("de", "vierte")).toBeNull();
		expect(await line("de", "gehen")).toBeNull();
	});

	it("испанский, французский, итальянский — артикли и элизия", async () => {
		expect(await line("es", "casa")).toBe("la casa");
		// Первой идёт фамилия «Casas» без русских слов — берётся casa.
		expect(await line("es", "casas")).toBe("la casa");
		expect(await line("fr", "hommes")).toBe("l'homme");
		expect(await line("it", "zio")).toBe("lo zio");
		expect(await line("it", "studente")).toBe("lo studente");
		expect(await line("it", "amico")).toBe("l'amico");
		// Три словаря целиком: в полном прогоне под нагрузкой 5 с не хватало.
	}, 30_000);

	it("язык без артиклей — род пометкой", async () => {
		expect(await line("ru", "книги")).toBe("книга · f");
	});

	it("словосочетание и пустые статьи — без строки", () => {
		const entry: DictEntry = {
			lemma: "zeile",
			head: "Zeile",
			g: "f",
			pos: ["noun"],
			senses: [],
		};
		expect(lemmaLine("die Zeile", [entry], "de")).toBeNull();
		expect(lemmaLine("Zeile", [], "de")).toBeNull();
	});

	it("английская дорожка — карточка без строки леммы, как раньше", () => {
		const run: DictEntry = {
			lemma: "run",
			pos: ["verb"],
			senses: [{ pos: "verb", gloss: "to move fast", ru: ["бежать"] }],
		};
		expect(wordCard("ran", [run])).toEqual({
			kind: "words",
			word: "ran",
			words: ["бежать"],
		});
		expect(wordCard("ran", [run], "ru", "en")).toEqual(wordCard("ran", [run]));
	});
});
