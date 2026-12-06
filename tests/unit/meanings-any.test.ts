// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { signal } from "@preact/signals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WordRow } from "../../src/core/collection";
import type { Cue } from "../../src/core/cues";
import type { DictEntry } from "../../src/core/dictionary";
import { answersLaterText, meaningsLang, uiLang } from "../../src/core/i18n";
import { createPopup, type PopupWords } from "../../src/core/overlay/popup";
import type { Translator } from "../../src/core/ports";
import { createScene, type SceneStore } from "../../src/core/scene";
import type { SceneContext } from "../../src/core/session";
import { fileSuffix } from "../../src/core/subtitles";
import { wordCard } from "../../src/core/word-card";
import { deleteWord } from "../../src/db/library";
import { enqueuePack } from "../../src/db/outbox";
import { openDb, type WordsDb } from "../../src/db/schema";

// Я4a-2: «Meanings in» — любой из 31. Значения не на русском и не на английском: русских слов
// словаря нет нигде, слово — строка переводчика, ответы ИИ — «позже» (до Я4b), профиль Words — свой.

const tick = () => new Promise((done) => setTimeout(done));

afterEach(() => {
	meaningsLang.value = "ru";
	uiLang.value = "en";
});

const RUN: DictEntry = {
	lemma: "run",
	pos: ["verb"],
	senses: [{ pos: "verb", gloss: "to move quickly", ru: ["бежать"] }],
};

describe("карточка слова", () => {
	it("значения по-немецки — без русских слов словаря, строку даст переводчик", () => {
		expect(wordCard("run", [RUN], "de")).toEqual({
			kind: "unknown",
			word: "run",
		});
		expect(wordCard("the", [], "de")).toEqual({
			kind: "note",
			word: "the",
			note: "article",
		});
		// Русский и английский — как раньше.
		expect(wordCard("run", [RUN], "ru")).toMatchObject({ words: ["бежать"] });
		expect(wordCard("run", [RUN], "en")).toMatchObject({
			words: ["to move quickly"],
		});
	});
});

describe("слой 2: ответы ИИ на новом языке значений — позже", () => {
	const cue: Cue = { id: "1", startMs: 0, endMs: 1, text: "Tyler ran away." };
	const store: SceneStore = {
		getLookup: vi.fn(async () => null),
		putLookup: vi.fn(async () => {}),
		getExplanation: vi.fn(async () => null),
		putExplanation: vi.fn(async () => {}),
	};
	const translator: Translator = {
		info: { provider: "x", model: "m", promptVersion: 1, kind: "cloud" },
		translateBatch: async () => ({ items: [] }),
		lookup: vi.fn(),
		explain: vi.fn(),
		chat: vi.fn(),
	};
	const req = { cue, before: [], after: [], term: "ran" };

	it("значение, объяснение и чат на немецком — «позже», без запроса и кэша", async () => {
		const scene = createScene({
			translator: () => translator,
			store,
			lang: () => "de",
		});
		expect(await scene.meaning(req, "run")).toEqual({
			kind: "later",
			lang: "de",
		});
		expect(await scene.explain(req)).toEqual({ kind: "later", lang: "de" });
		expect(await scene.chat({ ...req, turns: [] })).toEqual({
			kind: "later",
			lang: "de",
		});
		expect(translator.lookup).not.toHaveBeenCalled();
		expect(translator.explain).not.toHaveBeenCalled();
		expect(translator.chat).not.toHaveBeenCalled();
		expect(store.getExplanation).not.toHaveBeenCalled();
	});

	it("пометка называет язык на языке интерфейса", () => {
		uiLang.value = "ru";
		expect(answersLaterText("de")).toBe(
			"Ответы ИИ на языке «Немецкий» — в следующих версиях",
		);
	});
});

describe("попап: значения по-немецки на английском ролике", () => {
	const CUE: Cue = { id: "1", startMs: 0, endMs: 2000, text: "run away" };

	function setup() {
		const lookupWords = vi.fn(async (list: readonly string[]) =>
			Object.fromEntries(list.map((w) => [w, [RUN]])),
		);
		const fallback = vi.fn(async () => "laufen");
		const add = vi.fn(async () => "id1");
		const meaning = vi.fn(async () => ({ kind: "later", lang: "de" }));
		const explain = vi.fn(async () => ({ kind: "later", lang: "de" }));
		const words: PopupWords = {
			lookup: { lookupWords } as unknown as PopupWords["lookup"],
			fallback,
			scene: {
				explain,
				chat: vi.fn(),
				meaning,
			} as unknown as NonNullable<PopupWords["scene"]>,
			collection: {
				saved: signal([]),
				add,
				refine: vi.fn(),
				remove: vi.fn(),
				ready: vi.fn(async () => {}),
			} as unknown as NonNullable<PopupWords["collection"]>,
		};
		const shown = signal<Cue | null>(null);
		const context = signal<SceneContext | null>({
			cues: [CUE],
			videoKey: "youtube:abc",
			trackKey: "youtube:abc:en.human",
		});
		const popup = createPopup(
			shown,
			context,
			words,
			signal([]),
			() => undefined,
		);
		const cue = document.createElement("div");
		cue.className = "cue";
		const word = document.createElement("span");
		word.className = "w";
		word.dataset.i = "0";
		cue.append(word);
		document.body.append(cue);
		shown.value = CUE;
		return { popup, word, fallback, add, meaning, explain };
	}

	it("строка переводчика en→de; «+» уносит её значением, уточнения ИИ нет", async () => {
		meaningsLang.value = "de";
		const s = setup();
		await tick();
		s.popup.hover.enter(0, s.word);
		await tick();
		expect(s.fallback).toHaveBeenCalledWith("run", { from: "en", to: "de" });
		expect(s.popup.view.value?.card).toEqual({ kind: "unknown", word: "run" });
		expect(s.popup.view.value?.fallback).toBe("laufen");
		expect(s.popup.view.value).toHaveProperty("save");
		s.popup.on.add();
		await tick();
		await tick();
		expect(s.add).toHaveBeenCalledWith(
			expect.objectContaining({ term: "run", meaning: "laufen" }),
		);
	});

	it("клик — объяснение «позже» с языком, чата нет", async () => {
		meaningsLang.value = "de";
		const s = setup();
		await tick();
		s.popup.hover.enter(0, s.word);
		await tick();
		s.popup.hover.click(0, s.word);
		await tick();
		expect(s.popup.view.value?.explain).toEqual({
			state: "later",
			text: "AI answers in German will come in a later version",
		});
		s.popup.on.openChat();
		expect(s.popup.view.value?.chat).toBeUndefined();
	});
});

describe("файлы и Words на новом языке значений", () => {
	it("экспорт: код языка значений вместо ru", () => {
		expect(fileSuffix("srt-en-ru", "de")).toBe("en-de.srt");
		expect(fileSuffix("txt-ru", "de")).toBe("de.txt");
		expect(fileSuffix("srt-en-ru", "ru")).toBe("en-ru.srt");
		expect(fileSuffix("srt-en-ru", "en")).toBe("en-simple.srt");
		expect(fileSuffix("md", "de")).toBe("md");
	});

	let db: WordsDb;
	beforeEach(async () => {
		db = openDb(`meanings-any-${crypto.randomUUID()}`);
		await db.open();
	});
	afterEach(() => db.delete());

	const word = (id: string, over: Partial<WordRow> = {}): WordRow => ({
		id,
		videoKey: "youtube:v",
		cueId: "1",
		startMs: 0,
		endMs: 1,
		term: id,
		lemmas: [id],
		meaning: "m",
		generalMeanings: [],
		example: "x",
		learning: "en",
		createdAt: 1,
		...over,
	});

	it("пакет сбора и отмена слова — в профиль en → de", async () => {
		await db.words.bulkPut([
			word("ru", { audioKey: "k1" }),
			word("de", { audioKey: "k2", lang: "de", sentTerm: "run" }),
		]);
		await enqueuePack(db, "youtube:v", [], "de");
		expect(await db.outbox.toArray()).toMatchObject([
			{ kind: "pack", wordIds: ["de"], lang: "de" },
		]);
		await db.words.update("de", { sentDeck: "YouTube" });
		await deleteWord(db, "de");
		expect((await db.outbox.toArray()).at(-1)).toMatchObject({
			kind: "remove",
			item: { nativeCode: "de", term: "run" },
		});
	});
});
