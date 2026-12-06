import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	ANTHROPIC_KEY,
	GEMINI_KEY,
	PROVIDER_KEY,
} from "../../src/adapters/settings";
import { CLAUDE_INFO } from "../../src/adapters/translators/anthropic";
import { chooseTranslator } from "../../src/adapters/translators/choice";
import type { WordRow } from "../../src/core/collection";
import type { DictEntry } from "../../src/core/dictionary";
import { MEANINGS_KEY, meaningsOf } from "../../src/core/i18n";
import { knownTerms } from "../../src/core/known";
import { presentTerms } from "../../src/core/known-sync";
import { PRACTICE_SYSTEM } from "../../src/core/llm/prompt";
import { PRACTICE_SYSTEM_EN } from "../../src/core/llm/prompt-en";
import {
	createLlmTranslator,
	type LlmRequest,
} from "../../src/core/llm/translator";
import type { Translator } from "../../src/core/ports";
import { explainKey, lookupKey } from "../../src/core/scene";
import { fileSuffix } from "../../src/core/subtitles";
import {
	recordLang,
	type TranslatorInfo,
	translationKey,
} from "../../src/core/translation";
import { cleanGloss, wordCard } from "../../src/core/word-card";
import { deleteWord, forgetGoneFromWords } from "../../src/db/library";
import { enqueuePack } from "../../src/db/outbox";
import { openDb, type WordsDb } from "../../src/db/schema";

// Язык значений (27h): английский — пересказ, значения и ответы по-английски, свой профиль Words.

const cloud = (info: TranslatorInfo): Translator => ({
	info,
	translateBatch: async () => ({ items: [] }),
});
const choose = (values: Record<string, unknown>) =>
	chooseTranslator(values, cloud);

describe("выбор переводчика", () => {
	it("по умолчанию — русский, мусор — тоже; любой из 31 — он сам (Я4a-2)", () => {
		expect(meaningsOf(undefined)).toBe("ru");
		expect(meaningsOf("klingon")).toBe("ru");
		expect(meaningsOf("en")).toBe("en");
		expect(meaningsOf("de")).toBe("de");
	});

	// Я3: «нужен ключ» Gemini при Chrome решает runner по языку дорожки (en → en), см. translate-runner.
	it("английские значения: облачному — `lang: en`, Chrome — пара в `to`", () => {
		const claude = choose({
			[PROVIDER_KEY]: "anthropic",
			[ANTHROPIC_KEY]: "k",
			[MEANINGS_KEY]: "en",
		});
		expect(claude.kind === "cloud" && claude.translator.info).toEqual({
			...CLAUDE_INFO,
			lang: "en",
		});
		expect(
			choose({
				[PROVIDER_KEY]: "chrome",
				[GEMINI_KEY]: "k",
				[MEANINGS_KEY]: "en",
			}),
		).toEqual({ kind: "pack", to: "en" });
		// Русские — как раньше, без поля `lang`.
		const ru = choose({ [PROVIDER_KEY]: "anthropic", [ANTHROPIC_KEY]: "k" });
		expect(ru.kind === "cloud" && "lang" in ru.translator.info).toBe(false);
	});
});

describe("кэши", () => {
	it("ключ перевода: у английского — хвост `:en`, русский прежний", () => {
		expect(translationKey("t", CLAUDE_INFO)).not.toMatch(/:en$/);
		const en = translationKey("t", { ...CLAUDE_INFO, lang: "en" });
		expect(en).toBe(`${translationKey("t", CLAUDE_INFO)}:en`);
		expect(recordLang({ key: en })).toBe("en");
		expect(recordLang({ key: translationKey("t", CLAUDE_INFO) })).toBe("ru");
	});

	it("значение и объяснение в сцене — свой ключ на английском", async () => {
		const cue = { id: "1", startMs: 0, endMs: 1, text: "Tyler ran away." };
		expect(await lookupKey("run", cue)).toBe(await lookupKey("run", cue, "ru"));
		expect(await lookupKey("run", cue, "en")).not.toBe(
			await lookupKey("run", cue),
		);
		const req = { cue, before: [], after: [], term: "ran" };
		expect(await explainKey(req, "en")).not.toBe(await explainKey(req));
	});
});

describe("промпты", () => {
	it("`lang: en` — пересказ простым английским и ответы по-английски", async () => {
		const sent: LlmRequest[] = [];
		const make = (info: TranslatorInfo) =>
			createLlmTranslator(info, async (req) => {
				sent.push(req);
				return { ok: true, text: "Some text." };
			});
		const req = {
			cue: { id: "1", startMs: 0, endMs: 1, text: "Gonna bail." },
			before: [],
			after: [],
			term: "bail",
		};
		await make({ ...CLAUDE_INFO, lang: "en" }).explain?.(req);
		await make(CLAUDE_INFO).explain?.(req);
		expect(sent[0]?.system).toContain("simple English");
		expect(sent[0]?.system).not.toContain("Russian");
		expect(sent[1]?.system).toContain("Explain in Russian");
	});

	it("чат игры (Д6): `lang: en` — свой английский промпт", async () => {
		const sent: LlmRequest[] = [];
		const make = (info: TranslatorInfo) =>
			createLlmTranslator(info, async (req) => {
				sent.push(req);
				return { ok: true, text: "Some text." };
			});
		const req = {
			cue: { id: "1", startMs: 0, endMs: 1, text: "Gonna bail." },
			before: [],
			after: [],
			dictation: "Dictated phrase: Gonna bail.",
			turns: [{ role: "user" as const, text: "Explain my mistakes" }],
		};
		await make({ ...CLAUDE_INFO, lang: "en" }).chat?.(req);
		await make(CLAUDE_INFO).chat?.(req);
		expect(sent[0]?.system).toBe(PRACTICE_SYSTEM_EN);
		expect(sent[1]?.system).toBe(PRACTICE_SYSTEM);
	});
});

describe("карточка слова по-английски", () => {
	const run: DictEntry = {
		lemma: "run",
		pos: ["verb"],
		senses: [
			{
				pos: "verb",
				gloss: "(intransitive) to move quickly on two feet",
				ru: ["бегать"],
			},
			{ pos: "noun", gloss: "act of running", ru: ["бег"] },
			{
				pos: "verb",
				gloss: "attack with the teeth — see also maul",
				ru: ["кусать"],
			},
			{ pos: "verb", gloss: "to move quickly on two feet", ru: ["бежать"] },
		],
	};

	it("определения из подписей значений: без пометок и отсылок, без повторов", () => {
		expect(cleanGloss("(transitive) to seize")).toBe("to seize");
		expect(cleanGloss("from a place; hence")).toBe("from a place");
		expect(wordCard("ran", [run], "en")).toEqual({
			kind: "words",
			word: "ran",
			words: [
				"to move quickly on two feet",
				"act of running",
				"attack with the teeth",
			],
		});
		expect(wordCard("ran", [run])).toMatchObject({
			words: ["бегать", "бег", "кусать"],
		});
	});

	it("артикль — пометка по-английски; статьи нет — `unknown`", () => {
		expect(wordCard("the", [], "en")).toEqual({
			kind: "note",
			word: "the",
			note: "article",
		});
		expect(wordCard("zzz", [], "en")).toEqual({ kind: "unknown", word: "zzz" });
	});
});

describe("Words: профиль по языку", () => {
	const pack = {
		profiles: [
			{ id: "R", learningCode: "en", nativeCode: "ru" },
			{ id: "E", learningCode: "en", nativeCode: "en" },
		],
		decks: [],
		entries: [
			{ profileID: "R", term: "run" },
			{ profileID: "E", term: "walk" },
		],
	};

	it("слова и написания — только профиля своего языка", () => {
		expect(knownTerms(pack).words).toEqual(["run"]);
		expect(knownTerms(pack, { native: "en" }).words).toEqual(["walk"]);
		expect([...presentTerms(pack, "en")]).toEqual(["walk"]);
		expect(() =>
			knownTerms(
				{ ...pack, profiles: [pack.profiles[0] as never] },
				{
					native: "en",
				},
			),
		).toThrow("English → English");
	});

	it("имя файла: `simple` вместо `ru`", () => {
		expect(fileSuffix("srt-en-ru")).toBe("en-ru.srt");
		expect(fileSuffix("srt-en-ru", "en")).toBe("en-simple.srt");
		expect(fileSuffix("txt-ru", "en")).toBe("simple.txt");
		expect(fileSuffix("md", "en")).toBe("md");
	});
});

describe("Words: очередь по языку слова", () => {
	let db: WordsDb;
	let n = 0;
	beforeEach(() => {
		db = openDb(`meanings-${n++}`);
	});
	afterEach(() => db.delete());

	const word = (id: string, over: Partial<WordRow> = {}): WordRow => ({
		id,
		videoKey: "youtube:v",
		cueId: id,
		startMs: 0,
		endMs: 1000,
		term: id,
		lemmas: [id],
		meaning: "m",
		generalMeanings: [],
		example: "x",
		learning: "en",
		createdAt: 1,
		...over,
	});

	it("отмена английского слова — в профиль en→en", async () => {
		await db.words.add(
			word("a", { lang: "en", sentTerm: "run", sentDeck: "YouTube" }),
		);
		await deleteWord(db, "a");
		expect((await db.outbox.toArray())[0]).toMatchObject({
			kind: "remove",
			item: { nativeCode: "en", term: "run" },
		});
	});

	it("пакет сбора — только слова своего языка, с языком в записи", async () => {
		await db.words.bulkPut([
			word("ru", { audioKey: "k1" }),
			word("en", { audioKey: "k2", lang: "en" }),
		]);
		await enqueuePack(db, "youtube:v", [], "en");
		expect(await db.outbox.toArray()).toMatchObject([
			{ kind: "pack", wordIds: ["en"], lang: "en" },
		]);
	});

	it("сверка со снимком не трогает слова другого профиля", async () => {
		await db.words.bulkPut([
			word("ru", { sentTerm: "run", sentDeck: "Y", exportedAt: 1 }),
			word("en", {
				sentTerm: "walk",
				sentDeck: "Y",
				exportedAt: 1,
				lang: "en",
			}),
		]);
		// Снимок профиля en→en без «walk»: уходит только английское слово.
		expect(await forgetGoneFromWords(db, new Set(), 10, "en")).toBe(1);
		expect((await db.words.toArray()).map((w) => w.id)).toEqual(["ru"]);
	});
});
