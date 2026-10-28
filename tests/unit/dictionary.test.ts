import "fake-indexeddb/auto";
import { readFileSync, statSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	bundleReader,
	candidates,
	contraction,
	type DictBundle,
	type DictMeta,
	lookup,
	phraseVariants,
} from "../../src/core/dictionary";
import { ensureDictionary, lookupWord } from "../../src/db/dictionary";
import { openDb, type WordsDb } from "../../src/db/schema";
import { createCollector } from "../../tools/build-dictionary/build";

const sample = (): DictBundle => {
	const collector = createCollector();
	for (const line of readFileSync("tests/fixtures/kaikki-sample.jsonl", "utf8")
		.split("\n")
		.filter(Boolean))
		collector.add(JSON.parse(line));
	return collector.finish();
};

const lemmas = (entries: { lemma: string }[]) => entries.map((e) => e.lemma);

describe("варианты написания", () => {
	it("регистр, апостроф, -in', притяжательное", () => {
		expect(candidates("Ran")).toEqual(["ran"]);
		expect(candidates("runnin’")).toEqual(["runnin'", "running"]);
		expect(candidates("John's")).toEqual(["john's", "john"]);
		expect(candidates("boys'")).toEqual(["boys'", "boys"]);
	});

	it("разговорное → словарное", () => {
		expect(candidates("Gonna")).toEqual(["gonna", "going"]);
		expect(candidates("'em")).toEqual(["'em", "them"]);
	});

	it("словосочетание: как есть, потом без дополнений внутри", () => {
		expect(phraseVariants("Pull it off")).toEqual(["pull it off", "pull off"]);
		expect(phraseVariants("gave up")).toEqual(["gave up"]);
		expect(phraseVariants("ran")).toEqual([]);
		expect(phraseVariants("it off")).toEqual(["it off"]);
	});

	it("стяжения по частям", () => {
		expect(contraction("you're")).toEqual(["you", "be"]);
		expect(contraction("didn't")).toEqual(["did", "not"]);
		expect(contraction("can't")).toEqual(["can", "not"]);
		expect(contraction("won't")).toEqual(["will", "not"]);
		expect(contraction("i'd")).toEqual(["i", "would"]);
		expect(contraction("run")).toBeNull();
		expect(contraction("'re")).toBeNull();
	});
});

describe("поиск в памяти", () => {
	const reader = bundleReader(sample());

	it("ran → run, gave → give", async () => {
		expect(lemmas(await lookup(reader, "ran"))).toEqual(["run"]);
		expect(lemmas(await lookup(reader, "gave"))).toEqual(["give"]);
	});

	it("сначала слово как лемма, затем леммы формы", async () => {
		expect(lemmas(await lookup(reader, "left"))).toEqual(["left", "leave"]);
		expect(lemmas(await lookup(reader, "I"))).toEqual(["i"]);
	});

	it("неизвестное слово → пусто", async () => {
		expect(await lookup(reader, "qwzx")).toEqual([]);
		expect(await lookup(reader, "constructor")).toEqual([]);
		expect(await lookup(reader, "__proto__")).toEqual([]);
	});

	it("стяжение: найденные части по порядку, без ненайденных", async () => {
		// В фикстуре нет `be`: у I'm остаётся только I, у I'd — I и would.
		expect(lemmas(await lookup(reader, "I’m"))).toEqual(["i"]);
		expect(lemmas(await lookup(reader, "I'd"))).toEqual(["i", "would"]);
		expect(await lookup(reader, "qwzx'll")).toEqual([]);
	});

	it("словосочетание: форма из таблицы, дополнение внутри, неизвестное", async () => {
		expect(lemmas(await lookup(reader, "gave up"))).toEqual(["give up"]);
		expect(lemmas(await lookup(reader, "Gave it up"))).toEqual(["give up"]);
		expect(await lookup(reader, "qwzx blorp")).toEqual([]);
	});

	it("runnin' → running → run", async () => {
		expect(lemmas(await lookup(reader, "runnin'"))).toEqual(["run"]);
	});
});

describe("словарь в IndexedDB", () => {
	let db: WordsDb;
	let n = 0;
	beforeEach(() => {
		db = openDb(`dict-${n++}`);
	});
	afterEach(() => db.delete());

	it("первый запуск загружает, повторный с той же версией — нет", async () => {
		const load = vi.fn(async () => sample());
		expect(await ensureDictionary(db, "v1", load, () => 100)).toBe(true);
		expect(await ensureDictionary(db, "v1", load, () => 200)).toBe(false);
		expect(load).toHaveBeenCalledTimes(1);
		expect(await db.meta.get("dictionary")).toMatchObject({
			version: "v1",
			loadedAt: 100,
		});
		expect(await db.dictionary.count()).toBe(9);
	});

	it("новая версия перезаливает: старых лемм не остаётся", async () => {
		await ensureDictionary(db, "v1", async () => sample());
		await ensureDictionary(db, "v2", async () => ({
			lemmas: { go: { pos: ["verb"], senses: [] } },
			forms: { went: ["go"] },
		}));
		expect(lemmas(await lookupWord(db, "went"))).toEqual(["go"]);
		expect(await lookupWord(db, "ran")).toEqual([]);
		expect((await db.meta.get("dictionary"))?.version).toBe("v2");
	});

	it("сорванная загрузка не оставляет ни строк, ни версии", async () => {
		// Фон убили посреди записи форм: транзакция откатывается вместе со статьями.
		vi.spyOn(db.forms, "bulkPut").mockRejectedValueOnce(new Error("убит"));
		await expect(
			ensureDictionary(db, "v1", async () => sample()),
		).rejects.toThrow("убит");
		expect(await db.meta.get("dictionary")).toBeUndefined();
		expect(await db.dictionary.count()).toBe(0);
		// Следующий старт загружает заново.
		expect(await ensureDictionary(db, "v1", async () => sample())).toBe(true);
	});

	it("поиск: ran → run, gave → give, неизвестное → пусто", async () => {
		await ensureDictionary(db, "v1", async () => sample());
		expect(lemmas(await lookupWord(db, "Ran"))).toEqual(["run"]);
		expect(lemmas(await lookupWord(db, "gave"))).toEqual(["give"]);
		expect(lemmas(await lookupWord(db, "left"))).toEqual(["left", "leave"]);
		expect(await lookupWord(db, "qwzx")).toEqual([]);
	});
});

// Собранный словарь лежит в репозитории (этап 13): `npm run dictionary`.
const FILE = "public/dictionary.json.gz";
describe("собранный словарь", () => {
	const meta: DictMeta = JSON.parse(
		readFileSync("public/dictionary.meta.json", "utf8"),
	);
	const bundle: DictBundle = JSON.parse(
		gunzipSync(readFileSync(FILE)).toString(),
	);
	const reader = bundleReader(bundle);

	it("не больше 10 МБ, meta сходится с файлом", () => {
		expect(statSync(FILE).size).toBeLessThanOrEqual(10 * 1024 * 1024);
		expect(meta.bytes).toBe(statSync(FILE).size);
		expect(Object.keys(bundle.lemmas)).toHaveLength(meta.lemmas);
	});

	it("ran → run, gave → give, неизвестное → пусто", async () => {
		expect(lemmas(await lookup(reader, "ran"))).toContain("run");
		expect(lemmas(await lookup(reader, "gave"))).toContain("give");
		expect(await lookup(reader, "qwzx")).toEqual([]);
	});

	it("стяжения и разговорное: частые промахи тестового набора (13b)", async () => {
		expect(lemmas(await lookup(reader, "you're"))).toEqual(["you", "be"]);
		expect(lemmas(await lookup(reader, "I'm"))).toEqual(["i", "be"]);
		expect(lemmas(await lookup(reader, "didn't"))).toEqual(["do", "not"]);
		expect(lemmas(await lookup(reader, "can't"))).toEqual(["can", "not"]);
		expect(lemmas(await lookup(reader, "gonna"))).toContain("go");
		expect(lemmas(await lookup(reader, "okay"))).toEqual(["ok"]);
	});

	it("словосочетания: формы фразовых глаголов (этап 16b)", async () => {
		expect(lemmas(await lookup(reader, "pulled it off"))).toEqual(["pull off"]);
		expect(lemmas(await lookup(reader, "figured out"))).toEqual(["figure out"]);
		expect(lemmas(await lookup(reader, "got away with"))).toEqual([
			"get away with",
		]);
		expect(await lookup(reader, "the qwzx")).toEqual([]);
	});

	it("у run есть IPA и русское значение", async () => {
		const [run] = await lookup(reader, "run");
		expect(run?.ipa).toBeTruthy();
		expect(run?.senses.some((s) => s.ru.length)).toBe(true);
	});
});
