import { readFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { readKnownPack } from "../../src/adapters/words/wordspack-reader";
import { savedTokens } from "../../src/core/collection";
import { tokenize } from "../../src/core/cues";
import type { DictEntry } from "../../src/core/dictionary";
import { uiLang } from "../../src/core/i18n";
import {
	createKnown,
	isKnownSummary,
	type KnownPack,
	knownLemmas,
	knownRows,
	knownTerm,
	knownTerms,
	litWords,
} from "../../src/core/known";

// Здесь проверяются русские надписи; английские — в i18n.test.ts.
uiLang.value = "ru";

const entry = (lemma: string, ru: string[] = ["слово"]) =>
	({
		lemma,
		pos: ["verb"],
		senses: [{ pos: "verb", gloss: "", ru }],
	}) satisfies DictEntry;

const pack = (
	terms: (string | { term: string; deckID?: string; kind?: string })[],
	extra: Partial<KnownPack> = {},
): KnownPack => ({
	profiles: [{ id: "en", learningCode: "en", nativeCode: "ru" }],
	decks: [{ id: "hear", name: "Friends › S02E05 · на слух" }],
	entries: terms.map((t) => ({
		profileID: "en",
		...(typeof t === "string" ? { term: t } : t),
	})),
	...extra,
});

describe("эталон Words (этап 19)", () => {
	it("слово и выражение берутся, фразы и «· на слух» — нет", () => {
		const bytes = new Uint8Array(
			readFileSync("tests/fixtures/words-etalon.wordspack"),
		);
		expect(knownTerms(readKnownPack(bytes))).toEqual({
			words: ["cantankerous"],
			expressions: ["mine has own example"],
		});
	});
});

describe("readKnownPack", () => {
	it("zip без words.json", () => {
		const zip = zipSync({ "README.txt": strToU8("x") });
		expect(() => readKnownPack(zip)).toThrow("нет words.json");
	});
	it("не zip", () => {
		expect(() => readKnownPack(new Uint8Array([1, 2, 3]))).toThrow(
			"нет words.json",
		);
	});
	it("words.json без entries", () => {
		const zip = zipSync({ "words.json": strToU8('{"profiles":[]}') });
		expect(() => readKnownPack(zip)).toThrow(
			"Пакет Words не читается: entries",
		);
	});
});

describe("knownTerm", () => {
	it("чистка", () => {
		expect(knownTerm("to give up")).toBe("give up");
		expect(knownTerm("a piece of cake")).toBe("piece of cake");
		expect(knownTerm("run (бегать)")).toBe("run");
		expect(knownTerm("Hello!")).toBe("Hello");
		expect(knownTerm("to")).toBe("to");
	});
});

describe("knownTerms", () => {
	it("чужой профиль пропущен", () => {
		const p = pack(["run"], {
			profiles: [
				{ id: "en", learningCode: "en", nativeCode: "ru" },
				{ id: "de", learningCode: "de", nativeCode: "ru" },
			],
		});
		p.entries.push({ profileID: "de", term: "laufen" });
		expect(knownTerms(p)).toEqual({ words: ["run"], expressions: [] });
	});
	it("нет профиля en→ru", () => {
		expect(() => knownTerms(pack(["run"], { profiles: [] }))).toThrow(
			"нет профиля",
		);
	});
	it("длина, служебные, дубли, запись без колоды", () => {
		const out = knownTerms(
			pack([
				"one two three four five",
				"one two three four",
				"I",
				"the",
				"You",
				"Run",
				"run",
				{ term: "hidden", deckID: "hear" },
				{ term: "full phrase", kind: "phrase" },
			]),
		);
		expect(out).toEqual({
			words: ["Run"],
			expressions: ["one two three four"],
		});
	});
	it("всё отфильтровано", () => {
		expect(() => knownTerms(pack(["I", "the"]))).toThrow("нет слов");
	});
});

describe("knownLemmas", () => {
	it("форма сводится к лемме", () => {
		expect(knownLemmas("ran", [entry("run")])).toEqual(["run"]);
	});
	it("слово, которое само лемма, остаётся собой", () => {
		expect(knownLemmas("left", [entry("left"), entry("leave")])).toEqual([
			"left",
		]);
		expect(knownLemmas("saw", [entry("saw"), entry("see")])).toEqual(["saw"]);
	});
	it("saw без статьи saw — see", () => {
		expect(knownLemmas("saw", [entry("see")])).toEqual(["see"]);
	});
	it("стяжение — само", () => {
		expect(knownLemmas("mustn't", [])).toEqual(["mustn't"]);
	});
	it("выражение и слово без статей", () => {
		expect(knownLemmas("give up", [entry("give up")])).toEqual(["give up"]);
		expect(knownLemmas("Zorp", [])).toEqual(["zorp"]);
	});
	it("служебные леммы выкинуты", () => {
		expect(knownLemmas("wills", [entry("will")])).toEqual([]);
	});
});

describe("knownRows", () => {
	it("дубль леммы — первая строка", () => {
		const rows = knownRows(
			{ words: ["ran", "run"], expressions: [] },
			{ ran: [entry("run")], run: [entry("run")] },
			5,
		);
		expect(rows).toEqual([
			{
				learning: "en",
				lemma: "run",
				term: "ran",
				source: "words",
				importedAt: 5,
			},
		]);
	});
});

describe("подсветка известных", () => {
	const found = (text: string) =>
		Object.fromEntries(
			tokenize(text).map((t) => [
				t.text,
				t.text === "runs" || t.text === "run" ? [entry("run")] : [],
			]),
		);
	it("run подсвечивает run, не They", () => {
		const text = "They run every day.";
		const tokens = tokenize(text);
		const hit = [...savedTokens(tokens, found(text), [{ lemmas: ["run"] }])];
		expect(hit.map((i) => tokens[i]?.text)).toEqual(["run"]);
	});
	it("выражение give up", () => {
		const text = "She runs and gave up.";
		const tokens = tokenize(text);
		const f = { ...found(text), gave: [entry("give")], up: [] };
		const hit = [...savedTokens(tokens, f, [{ lemmas: ["give", "up"] }])];
		expect(hit.length).toBeGreaterThan(0);
	});
});

describe("createKnown", () => {
	it("читает леммы и перечитывает", async () => {
		const knownLemmas = vi
			.fn()
			.mockResolvedValueOnce([{ lemma: "run" }])
			.mockResolvedValueOnce([
				{ lemma: "run" },
				{ lemma: "see", mature: true },
			]);
		const known = createKnown({ store: { knownLemmas } });
		await vi.waitFor(() =>
			expect(known.words.value).toEqual([{ lemmas: ["run"] }]),
		);
		await known.refresh();
		expect(known.words.value).toEqual([
			{ lemmas: ["run"] },
			{ lemmas: ["see"], mature: true },
		]);
	});
});

describe("мост: пустой список и сводка", () => {
	const pack = (entries: KnownPack["entries"], profiles = ruProfile()) => ({
		profiles,
		decks: [],
		entries,
	});
	function ruProfile() {
		return [{ id: "p", learningCode: "en", nativeCode: "ru" }];
	}

	it("allowEmpty: библиотека без слов — пустые списки", () => {
		expect(knownTerms(pack([]), { allowEmpty: true })).toEqual({
			words: [],
			expressions: [],
		});
		// Только служебные слова — тоже пусто, не ошибка.
		expect(
			knownTerms(pack([{ profileID: "p", term: "the" }]), { allowEmpty: true }),
		).toEqual({ words: [], expressions: [] });
	});
	it("без allowEmpty пустой список по-прежнему ошибка", () => {
		expect(() => knownTerms(pack([]))).toThrow("нет слов для подсветки");
	});
	it("нет профиля en→ru — ошибка и с allowEmpty", () => {
		const de = [{ id: "d", learningCode: "en", nativeCode: "de" }];
		expect(() => knownTerms(pack([], de), { allowEmpty: true })).toThrow(
			"нет профиля",
		);
	});
	it("isKnownSummary: годная, со changedAt, мусор", () => {
		const ok = { words: 1, expressions: 0, file: "a", at: 1 };
		expect(isKnownSummary(ok)).toBe(true);
		expect(isKnownSummary({ ...ok, changedAt: "2026-11-04T10:00:00Z" })).toBe(
			true,
		);
		expect(isKnownSummary(null)).toBe(false);
		expect(isKnownSummary("x")).toBe(false);
		expect(isKnownSummary({ file: "a" })).toBe(false);
	});
});

describe("стадии из Words (М8)", () => {
	const staged = (
		items: [string, string | undefined][],
		deck = "d1",
	): KnownPack => ({
		profiles: [{ id: "en", learningCode: "en", nativeCode: "ru" }],
		decks: [],
		entries: items.map(([term, stage]) => ({
			profileID: "en",
			deckID: deck,
			term,
			...(stage && { stage }),
		})),
	});

	it("knownTerms: выученные — в mature, остальные стадии и без стадии — нет", () => {
		expect(
			knownTerms(
				staged([
					["run", "known"],
					["see", "learning"],
					["go", "new"],
					["give up", "known"],
					["walk", undefined],
				]),
			),
		).toEqual({
			words: ["run", "see", "go", "walk"],
			expressions: ["give up"],
			mature: ["run", "give up"],
		});
	});

	it("knownTerms: слово в двух колодах выучено только если выучено в обеих", () => {
		expect(
			knownTerms(
				staged([
					["run", "known"],
					["Run", "learning"],
					["see", "known"],
					["see", "known"],
				]),
			).mature,
		).toEqual(["see"]);
	});

	it("knownTerms: без стадий (Words 1.x, файл) — mature нет", () => {
		expect("mature" in knownTerms(staged([["run", undefined]]))).toBe(false);
	});

	it("knownRows: mature на строке; лемма, которую ещё учат, побеждает выученную", () => {
		const rows = knownRows(
			{ words: ["ran", "run", "see"], expressions: [], mature: ["ran", "see"] },
			{ ran: [entry("run")], run: [entry("run")], see: [entry("see")] },
			5,
		);
		expect(rows).toEqual([
			{
				learning: "en",
				lemma: "run",
				term: "run",
				source: "words",
				importedAt: 5,
			},
			{
				learning: "en",
				lemma: "see",
				term: "see",
				source: "words",
				importedAt: 5,
				mature: true,
			},
		]);
	});

	it("litWords: выученные гаснут, отмеченное в EX и выученное в Words — тоже", () => {
		const lit = litWords(
			[{ lemmas: ["see"] }, { lemmas: ["go"] }, { lemmas: ["give", "up"] }],
			[
				{ lemmas: ["run"] },
				{ lemmas: ["see"], mature: true },
				{ lemmas: ["give"], mature: true },
			],
		);
		expect(lit).toEqual([
			{ lemmas: ["go"] },
			{ lemmas: ["give", "up"] },
			{ lemmas: ["run"] },
		]);
	});
});
