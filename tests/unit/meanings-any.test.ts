// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { signal } from "@preact/signals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WordRow } from "../../src/core/collection";
import type { Cue } from "../../src/core/cues";
import type { DictEntry } from "../../src/core/dictionary";
import { meaningsLang, uiLang } from "../../src/core/i18n";
import type { LangCode } from "../../src/core/languages";
import { createPopup, type PopupWords } from "../../src/core/overlay/popup";
import type { Translator } from "../../src/core/ports";
import {
	createScene,
	explainKey,
	lookupKey,
	SCENE_PROMPT_VERSION,
	type SceneStore,
} from "../../src/core/scene";
import type { SceneContext } from "../../src/core/session";
import { fileSuffix } from "../../src/core/subtitles";
import { wordCard } from "../../src/core/word-card";
import { deleteWord } from "../../src/db/library";
import { enqueuePack } from "../../src/db/outbox";
import { openDb, type WordsDb } from "../../src/db/schema";

// Я4a-2 и Я4b: «Meanings in» — любой из 31. Значения не на русском и не на английском: русских слов
// словаря нет нигде, слово — строка переводчика, ответы ИИ — шаблоном пары, профиль Words — свой.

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

describe("слой 2 на любой паре (Я4b)", () => {
	const cue: Cue = { id: "1", startMs: 0, endMs: 1, text: "Tyler ran away." };
	const memory = () => {
		const rows = new Map<string, unknown>();
		const store: SceneStore = {
			getLookup: vi.fn(async (key) => (rows.get(key) as never) ?? null),
			putLookup: vi.fn(async (row) => void rows.set(row.key, row)),
			getExplanation: vi.fn(async (key) => (rows.get(key) as never) ?? null),
			putExplanation: vi.fn(async (row) => void rows.set(row.key, row)),
		};
		return store;
	};
	const llm = (): Translator => ({
		info: { provider: "x", model: "m", promptVersion: 1, kind: "cloud" },
		translateBatch: async () => ({ items: [] }),
		lookup: vi.fn(async () => ({ lemma: "laufen", meaning: "rennen" })),
		explain: vi.fn(async () => "Erklärung"),
		chat: vi.fn(async () => "Antwort"),
	});
	const req = { cue, before: [], after: [], term: "ran" };

	it("значения по-немецки: значение, объяснение и чат — от переводчика пары", async () => {
		const t = llm();
		const translator = vi.fn((_from: LangCode) => t);
		const scene = createScene({
			translator,
			store: memory(),
			lang: () => "de",
		});
		expect(await scene.meaning(req, "run")).toEqual({
			kind: "word",
			lemma: "laufen",
			meaning: "rennen",
			cached: false,
		});
		expect(await scene.explain(req)).toMatchObject({ text: "Erklärung" });
		expect(await scene.chat({ ...req, turns: [] })).toMatchObject({
			text: "Antwort",
		});
		expect(translator.mock.calls.map(([from]) => from)).toEqual([
			"en",
			"en",
			"en",
		]);
	});

	it("реплика немецкая — переводчик пары `de`, свой кэш", async () => {
		const t = llm();
		const translator = vi.fn((_from: LangCode) => t);
		const store = memory();
		const scene = createScene({ translator, store });
		await scene.explain({ ...req, from: "de" });
		await scene.explain(req);
		expect(translator.mock.calls.map(([from]) => from)).toEqual(["de", "en"]);
		expect(t.explain).toHaveBeenCalledTimes(2);
		// Повтор — из кэша своей пары.
		expect(await scene.explain({ ...req, from: "de" })).toMatchObject({
			cached: true,
		});
	});

	it("`asks` — есть облачный этой пары", () => {
		const t = llm();
		const scene = createScene({
			translator: (from) => (from === "de" ? t : null),
			store: memory(),
		});
		expect(scene.asks("de")).toBe(true);
		expect(scene.asks("fr")).toBe(false);
	});

	it("ключи: en → ru и en → en прежние, у пар по шаблону — свои", async () => {
		const legacy = async (lang: LangCode) =>
			sha(["run", cue.text, ...(lang === "ru" ? [] : [lang])]);
		expect(await lookupKey("run", cue)).toBe(await legacy("ru"));
		expect(await lookupKey("run", cue, "en")).toBe(await legacy("en"));
		const keys = await Promise.all([
			lookupKey("run", cue, "de"),
			lookupKey("run", cue, "ru", "de"),
			lookupKey("run", cue, "de", "de"),
			lookupKey("run", cue),
		]);
		expect(new Set(keys).size).toBe(4);
		expect(await explainKey({ ...req, from: "de" })).toBe(
			await explainKey(req, "ru", "de"),
		);
		expect(await explainKey({ ...req, from: "de" })).not.toBe(
			await explainKey(req),
		);
	});
});

// Прежний ключ `lookups` (27h) — как его считала сцена до Я4b.
async function sha(parts: unknown[]): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(JSON.stringify([SCENE_PROMPT_VERSION, ...parts])),
	);
	return [...new Uint8Array(digest)]
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

function popupSetup(trackKey: string, asks: boolean) {
	const CUE: Cue = { id: "1", startMs: 0, endMs: 2000, text: "run away" };
	const lookupWords = vi.fn(async (list: readonly string[]) =>
		Object.fromEntries(list.map((w) => [w, [RUN]])),
	);
	const fallback = vi.fn(async () => "laufen");
	const add = vi.fn(async () => "id1");
	const refine = vi.fn(async () => {});
	const meaning = vi.fn(async (_req: unknown, ..._rest: unknown[]) => ({
		kind: "word",
		lemma: "rennen",
		meaning: "laufen weg",
		cached: false,
	}));
	const explain = vi.fn(async (_req: unknown, ..._rest: unknown[]) =>
		asks
			? { kind: "text", text: "Erklärung", cached: false }
			: { kind: "needs-key" },
	);
	const chat = vi.fn(async (_req: unknown, ..._rest: unknown[]) => ({
		kind: "text",
		text: "Antwort",
		cached: false,
	}));
	const words: PopupWords = {
		lookup: { lookupWords } as unknown as PopupWords["lookup"],
		fallback,
		scene: {
			explain,
			chat,
			meaning,
			asks: () => asks,
		} as unknown as NonNullable<PopupWords["scene"]>,
		collection: {
			saved: signal([]),
			add,
			refine,
			remove: vi.fn(),
			ready: vi.fn(async () => {}),
		} as unknown as NonNullable<PopupWords["collection"]>,
	};
	const shown = signal<Cue | null>(null);
	const context = signal<SceneContext | null>({
		cues: [CUE],
		videoKey: "youtube:abc",
		trackKey,
	});
	const popup = createPopup(shown, context, words, signal([]), () => undefined);
	const cue = document.createElement("div");
	cue.className = "cue";
	const word = document.createElement("span");
	word.className = "w";
	word.dataset.i = "0";
	cue.append(word);
	document.body.append(cue);
	shown.value = CUE;
	return {
		popup,
		word,
		fallback,
		add,
		refine,
		meaning,
		explain,
		chat,
		lookupWords,
	};
}

describe("попап: значения по-немецки на английском ролике", () => {
	it("строка переводчика en→de; «+» уносит её, потом ИИ уточняет", async () => {
		meaningsLang.value = "de";
		const s = popupSetup("youtube:abc:en.human", true);
		await tick();
		s.popup.hover.enter(0, s.word);
		await tick();
		expect(s.fallback).toHaveBeenCalledWith("run", { from: "en", to: "de" });
		expect(s.popup.view.value?.card).toEqual({ kind: "unknown", word: "run" });
		expect(s.popup.view.value?.fallback).toBe("laufen");
		s.popup.on.add();
		await tick();
		await tick();
		expect(s.add).toHaveBeenCalledWith(
			expect.objectContaining({
				term: "run",
				meaning: "laufen",
				learning: "en",
			}),
		);
		expect(s.meaning.mock.calls[0]?.[0]).not.toHaveProperty("from");
		expect(s.refine).toHaveBeenCalledWith(
			"id1",
			{ term: "run", meaning: "laufen" },
			expect.objectContaining({ lemma: "rennen" }),
			"en",
		);
	});

	it("клик — объяснение текстом, из него — чат", async () => {
		meaningsLang.value = "de";
		const s = popupSetup("youtube:abc:en.human", true);
		await tick();
		s.popup.hover.enter(0, s.word);
		await tick();
		s.popup.hover.click(0, s.word);
		await tick();
		expect(s.popup.view.value?.explain).toEqual({
			state: "ready",
			text: "Erklärung",
		});
		s.popup.on.openChat();
		expect(s.popup.view.value?.chat?.open).toBe(true);
	});
});

describe("попап на немецкой дорожке (Я4b)", () => {
	it("с ключом: объяснение и чат на паре de, «+» — слово дорожки, форму даёт ИИ", async () => {
		const s = popupSetup("youtube:abc:de.human", true);
		await tick();
		s.popup.hover.enter(0, s.word);
		await tick();
		// Английский словарь немецкой дорожке не нужен.
		expect(s.lookupWords).not.toHaveBeenCalled();
		expect(s.popup.view.value).toHaveProperty("save");
		s.popup.hover.click(0, s.word);
		await tick();
		expect(s.explain.mock.calls[0]?.[0]).toMatchObject({
			term: "run",
			from: "de",
		});
		expect(s.popup.view.value?.explain?.state).toBe("ready");
		s.popup.on.openChat();
		s.popup.on.ask("Warum?");
		await tick();
		expect(s.chat.mock.calls[0]?.[0]).toMatchObject({ from: "de" });
		s.popup.on.add();
		await tick();
		await tick();
		expect(s.add).toHaveBeenCalledWith(
			expect.objectContaining({ term: "run", learning: "de" }),
		);
		expect(s.meaning).toHaveBeenCalledWith(
			expect.objectContaining({ from: "de" }),
			"run",
		);
		expect(s.refine).toHaveBeenCalledWith(
			"id1",
			expect.anything(),
			expect.objectContaining({ lemma: "rennen" }),
			"de",
		);
	});

	it("без ключа: «+» нет, клик — «нужен ключ»", async () => {
		const s = popupSetup("youtube:abc:de.human", false);
		await tick();
		s.popup.hover.enter(0, s.word);
		await tick();
		expect(s.popup.view.value).not.toHaveProperty("save");
		s.popup.hover.click(0, s.word);
		await tick();
		expect(s.popup.view.value?.explain?.state).toBe("needs-key");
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
