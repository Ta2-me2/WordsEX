import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DictBundle, lookup } from "../../src/core/dictionary";
import {
	bucketOf,
	ensureDictionary,
	ensureLangDictionary,
	FORM_BUCKETS,
	LEMMA_BUCKETS,
	langDictionaries,
	langDictionaryReader,
	langDictionaryVersion,
	lookupWord,
	removeLangDictionary,
} from "../../src/db/dictionary";
import { openDb, type WordsDb } from "../../src/db/schema";
import { lookupWords } from "../../src/db/serve";

// Словари других языков в IndexedDB (Я6, DECISIONS п. 283).

const GERMAN: DictBundle = {
	lemmas: {
		zeile: {
			head: "Zeile",
			g: "f",
			ipa: "/ˈt͡saɪ̯lə/",
			pos: ["noun"],
			senses: [{ pos: "noun", gloss: "line", ru: ["строка"] }],
		},
		sein: {
			ipa: "/zaɪ̯n/",
			pos: ["verb"],
			senses: [{ pos: "verb", gloss: "to be", ru: ["быть"] }],
		},
		was: {
			ipa: "/vas/",
			pos: ["pron"],
			senses: [{ pos: "pron", gloss: "what", ru: ["что"] }],
		},
	},
	forms: { ist: ["sein"], zeilen: ["zeile"], bin: ["sein"] },
};

const FRENCH: DictBundle = {
	lemmas: {
		homme: {
			pos: ["noun"],
			senses: [{ pos: "noun", gloss: "man", ru: ["человек"] }],
		},
	},
	forms: { hommes: ["homme"] },
};

const ENGLISH: DictBundle = {
	lemmas: {
		be: { pos: ["verb"], senses: [{ pos: "verb", gloss: "", ru: ["быть"] }] },
	},
	forms: { was: ["be"] },
};

/** Большой словарь: несколько пачек по 5 000 строк. */
function big(n: number): DictBundle {
	const lemmas: DictBundle["lemmas"] = {};
	const forms: DictBundle["forms"] = {};
	for (let i = 0; i < n; i++) {
		lemmas[`w${i}`] = { pos: ["noun"], senses: [] };
		forms[`f${i}`] = [`w${i}`];
	}
	return { lemmas, forms };
}

const lemmas = (entries: { lemma: string }[]) => entries.map((e) => e.lemma);

describe("словарь языка в IndexedDB (Я6)", () => {
	let db: WordsDb;
	let n = 0;
	beforeEach(() => {
		db = openDb(`lang-dict-${n++}`);
	});
	afterEach(() => db.delete());

	it("загружает и ищет по языку: ist → sein, Zeile → zeile с написанием и родом", async () => {
		expect(
			await ensureLangDictionary(
				db,
				"de",
				"v1",
				async () => GERMAN,
				undefined,
				() => 7,
			),
		).toBe(true);
		const reader = langDictionaryReader(db, "de");
		expect(lemmas(await lookup(reader, "ist", "de"))).toEqual(["sein"]);
		const [zeile] = await lookup(reader, "Zeile", "de");
		expect(zeile).toEqual({ lemma: "zeile", ...GERMAN.lemmas.zeile });
		expect(zeile).not.toHaveProperty("lang");
		expect(lemmas(await lookup(reader, "Zeilen", "de"))).toEqual(["zeile"]);
		expect(await lookup(reader, "Haus", "de")).toEqual([]);
		expect(await db.meta.get("dictionary:de")).toEqual({
			key: "dictionary:de",
			version: "v1",
			loadedAt: 7,
			rows: 6,
		});
		expect(await langDictionaryVersion(db, "de")).toBe("v1");
	});

	it("та же версия — без загрузки; новая — заменяет только свой язык", async () => {
		await ensureDictionary(db, "e1", async () => ENGLISH);
		await ensureLangDictionary(db, "fr", "f1", async () => FRENCH);
		const load = vi.fn(async () => GERMAN);
		expect(await ensureLangDictionary(db, "de", "v1", load)).toBe(true);
		expect(await ensureLangDictionary(db, "de", "v1", load)).toBe(false);
		expect(load).toHaveBeenCalledTimes(1);

		await ensureLangDictionary(db, "de", "v2", async () => ({
			lemmas: { haus: { pos: ["noun"], senses: [] } },
			forms: { häuser: ["haus"] },
		}));
		const de = langDictionaryReader(db, "de");
		expect(lemmas(await lookup(de, "Häuser", "de"))).toEqual(["haus"]);
		expect(await lookup(de, "ist", "de")).toEqual([]);
		expect(await langDictionaryVersion(db, "de")).toBe("v2");
		// Французский и английский не тронуты.
		const fr = langDictionaryReader(db, "fr");
		expect(lemmas(await lookup(fr, "hommes", "fr"))).toEqual(["homme"]);
		expect(lemmas(await lookupWord(db, "was"))).toEqual(["be"]);
		expect(await langDictionaries(db)).toEqual(["de", "fr"]);
	});

	it("прогресс растёт и кончается на 1; пачки по 5 000", async () => {
		const seen: number[] = [];
		await ensureLangDictionary(
			db,
			"fi",
			"v1",
			async () => big(6_000),
			(d) => seen.push(d),
		);
		expect(seen[0]).toBe(0);
		expect(seen.at(-1)).toBe(1);
		expect(seen).toEqual([...seen].sort((a, b) => a - b));
		// Корзины пишутся пачками по 512: шагов больше двух.
		expect(seen.length).toBeGreaterThan(4);
		// 6 000 статей и форм — не больше корзин, чем их число.
		const lemmaRows = await db.langLemmas.count();
		expect(lemmaRows).toBeGreaterThan(2_000);
		expect(lemmaRows).toBeLessThanOrEqual(LEMMA_BUCKETS);
		expect(await db.langForms.count()).toBeLessThanOrEqual(FORM_BUCKETS);
		const reader = langDictionaryReader(db, "fi");
		expect(lemmas(await lookup(reader, "f5999", "fi"))).toEqual(["w5999"]);
	});

	it("оборванная загрузка откатывается целиком: ни корзин, ни версии; следующий раз — заново", async () => {
		const put = db.langForms.bulkPut.bind(db.langForms);
		vi.spyOn(db.langForms, "bulkPut").mockRejectedValueOnce(new Error("убит"));
		await expect(
			ensureLangDictionary(db, "de", "v1", async () => GERMAN),
		).rejects.toThrow("убит");
		expect(await langDictionaryVersion(db, "de")).toBeUndefined();
		// Статьи успели лечь в той же транзакции — откатились вместе с формами.
		expect(await db.langLemmas.count()).toBe(0);
		expect(await lookupWords(db, ["Zeile"], "de")).toEqual({});
		vi.mocked(db.langForms.bulkPut).mockImplementation(put);
		expect(await ensureLangDictionary(db, "de", "v1", async () => GERMAN)).toBe(
			true,
		);
		expect(await db.langLemmas.count()).toBeGreaterThan(0);
		expect(
			lemmas(await lookup(langDictionaryReader(db, "de"), "ist", "de")),
		).toEqual(["sein"]);
	});

	it("удаление — только свой язык", async () => {
		await ensureLangDictionary(db, "de", "v1", async () => GERMAN);
		await ensureLangDictionary(db, "fr", "f1", async () => FRENCH);
		await removeLangDictionary(db, "de");
		expect(await langDictionaryVersion(db, "de")).toBeUndefined();
		expect(await db.langLemmas.where("lang").equals("de").count()).toBe(0);
		expect(await db.langLemmas.count()).toBe(1);
		expect(await db.langForms.count()).toBe(1);
		expect(await langDictionaries(db)).toEqual(["fr"]);
	});

	it("корзина ключа — устойчивая, в пределах числа корзин; constructor и __proto__ — не поля", async () => {
		expect(bucketOf("zeile", LEMMA_BUCKETS)).toBe(
			bucketOf("zeile", LEMMA_BUCKETS),
		);
		for (const key of ["", "a", "ä", "fünfte", "كتاب", "x".repeat(200)]) {
			const b = bucketOf(key, FORM_BUCKETS);
			expect(Number.isInteger(b) && b >= 0 && b < FORM_BUCKETS).toBe(true);
		}
		await ensureLangDictionary(db, "de", "v1", async () => GERMAN);
		const reader = langDictionaryReader(db, "de");
		expect(await lookup(reader, "constructor", "de")).toEqual([]);
		expect(await lookup(reader, "__proto__", "de")).toEqual([]);
	});

	it("`lookupWords` фона по языку: немецкое was — своё, английское — своё", async () => {
		await ensureDictionary(db, "e1", async () => ENGLISH);
		await ensureLangDictionary(db, "de", "v1", async () => GERMAN);
		const de = await lookupWords(db, ["Was", "ist", "Haus", "Was"], "de");
		expect(Object.keys(de)).toEqual(["Was", "ist", "Haus"]);
		expect(lemmas(de.Was ?? [])).toEqual(["was"]);
		expect(lemmas(de.ist ?? [])).toEqual(["sein"]);
		expect(de.Haus).toEqual([]);
		const en = await lookupWords(db, ["was"]);
		expect(lemmas(en.was ?? [])).toEqual(["be"]);
	});

	it("словаря языка нет — `{}` сразу", async () => {
		expect(await lookupWords(db, ["Zeile"], "de")).toEqual({});
	});
});
