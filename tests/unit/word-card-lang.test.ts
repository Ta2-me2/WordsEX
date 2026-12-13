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

	it("Н7: статья без русских слов — английское значение из неё, строку переводчика ждём", async () => {
		expect(await card("ja", "駐輪場")).toMatchObject({
			kind: "unknown",
			word: "駐輪場",
			gloss: ["bicycle parking area"],
		});
		// Другой язык значений: английские подписи — не его слова.
		expect(await card("ja", "駐輪場", "fr")).not.toHaveProperty("gloss");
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

describe("японская и китайская карточка (Я9b)", () => {
	const nomu: DictEntry = {
		lemma: "飲む",
		read: "のむ",
		pos: ["verb"],
		senses: [{ pos: "verb", gloss: "to drink", ru: ["пить"] }],
	};
	const xuexi: DictEntry = {
		lemma: "學習",
		read: "xuéxí",
		simp: "学习",
		pos: ["verb"],
		senses: [{ pos: "verb", gloss: "to study", ru: ["учиться"] }],
	};

	it("строка леммы — с чтением, даже если лемма равна слову", () => {
		expect(lemmaLine("飲みました", [nomu], "ja")).toBe("飲む · のむ");
		expect(lemmaLine("飲む", [nomu], "ja")).toBe("飲む · のむ");
	});

	it("китайская — письмом слова из реплики, с пиньинем", () => {
		expect(lemmaLine("学习", [xuexi], "zh")).toBe("学习 · xuéxí");
		expect(lemmaLine("學習", [xuexi], "zh")).toBe("學習 · xuéxí");
	});

	it("кана без чтения, равная слову, — без строки; частица — без строки, свой перевод", () => {
		const ii: DictEntry = {
			lemma: "いい",
			pos: ["adj"],
			senses: [{ pos: "adj", gloss: "good", ru: ["хороший"] }],
		};
		expect(lemmaLine("いい", [ii], "ja")).toBeNull();
		expect(wordCard("を", [], "ru", "ja")).toEqual({
			kind: "words",
			word: "を",
			words: ["(прямое дополнение)"],
		});
	});

	it("настоящие словари: 飲みました → 飲む · のむ, 学习 → 学习 · xuéxí, русские слова есть", async () => {
		expect(await line("ja", "飲みました")).toBe("飲む · のむ");
		expect(await line("zh", "学习")).toBe("学习 · xuéxí");
		for (const [lang, word] of [
			["ja", "飲みました"],
			["ja", "勉強"],
			["zh", "学习"],
			["zh", "今天"],
			["th", "ดื่ม"],
		] as const) {
			const got = await card(lang, word);
			expect(got.kind, `${lang} ${word}`).toBe("words");
		}
	}, 30_000);
});
