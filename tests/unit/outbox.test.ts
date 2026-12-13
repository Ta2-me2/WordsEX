import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AudioLine } from "../../src/core/audio-plan";
import type { WordRow } from "../../src/core/collection";
import type { PeekRow } from "../../src/core/diary";
import {
	deckFullName,
	type PackRow,
	READY_DELAY_MS,
} from "../../src/core/outbox";
import { createOutboxDrain } from "../../src/core/outbox-drain";
import type { BridgeResult, WordsOutbound } from "../../src/core/ports";
import type { VideoMeta } from "../../src/core/video";
import {
	addWord,
	deleteWord,
	forgetGoneFromWords,
	openVideo,
} from "../../src/db/library";
import {
	beginTask,
	dropTask,
	enqueueAdd,
	enqueuePack,
	finishTask,
	markReady,
	nextDue,
	packDraft,
	retryTask,
} from "../../src/db/outbox";
import { openDb, type WordsDb } from "../../src/db/schema";

let db: WordsDb;
let n = 0;
beforeEach(() => {
	db = openDb(`outbox-${n++}`);
});
afterEach(() => db.delete());

const word = (id: string, over: Partial<WordRow> = {}): WordRow => ({
	id,
	videoKey: "youtube:v",
	learning: "en",
	cueId: "1",
	startMs: 0,
	endMs: 1000,
	term: "run",
	lemmas: ["run"],
	meaning: "бежать",
	generalMeanings: [],
	example: "They run every day.",
	createdAt: 1,
	...over,
});

const tasks = () => db.outbox.orderBy("seq").toArray();

describe("deckFullName", () => {
	const base = { durationMs: 0 };
	it("сериал, фильм, YouTube", () => {
		const show: VideoMeta = {
			...base,
			platform: "netflix",
			videoId: "1",
			title: "t",
			show: "Severance",
			season: 1,
			episode: 3,
		};
		expect(deckFullName(show)).toBe("Severance › S01E03");
		const movie: VideoMeta = {
			...base,
			platform: "netflix",
			videoId: "2",
			title: "Heat",
		};
		expect(deckFullName(movie)).toBe("Heat");
		const yt: VideoMeta = {
			...base,
			platform: "youtube",
			videoId: "3",
			title: "How Trees Bend",
			channel: "Veritasium",
		};
		expect(deckFullName(yt)).toBe("Veritasium › How Trees Bend");
		expect(deckFullName(show, true)).toBe("Severance › S01E03 · на слух");
		expect(deckFullName(yt, true)).toBe(
			"Veritasium › How Trees Bend · на слух",
		);
	});
});

describe("очередь отправки", () => {
	it("addWord кладёт add с readyAt в будущем; markReady сдвигает его на «сейчас»", async () => {
		const before = Date.now();
		await addWord(db, word("a"));
		const [row] = await tasks();
		expect(row).toMatchObject({ kind: "add", wordId: "a" });
		expect((row as { readyAt: number }).readyAt).toBeGreaterThanOrEqual(
			before + READY_DELAY_MS,
		);
		expect(await nextDue(db, before)).toBeNull();
		await markReady(db, "a", before + 5);
		expect(await nextDue(db, before + 5)).toMatchObject({ wordId: "a" });
	});

	it("enqueueAdd не дублирует add одного слова", async () => {
		await enqueueAdd(db, "a", 10);
		await enqueueAdd(db, "a", 20);
		expect(await tasks()).toHaveLength(1);
	});

	it("неготовый add в голове стоит всей очереди, даже при готовом remove за ним", async () => {
		await enqueueAdd(db, "a", Date.now() + 100_000);
		await db.outbox.add({
			kind: "remove",
			wordId: "b",
			item: {
				learningCode: "en",
				nativeCode: "ru",
				deck: "X › Y",
				term: "go",
			},
		});
		expect(await nextDue(db, Date.now())).toBeNull();
	});

	it("add, помеченный sending, отдаётся и до готовности", async () => {
		await addWord(db, word("a"));
		const [row] = await tasks();
		if (row?.kind !== "add") throw new Error("нужен add");
		await beginTask(db, row, { term: "run", deck: "Канал › Видео" });
		expect(await nextDue(db, Date.now())).toMatchObject({
			kind: "add",
			sending: true,
		});
	});

	it("отмена до отправки гасит add и не создаёт remove", async () => {
		await addWord(db, word("a"));
		await deleteWord(db, "a");
		expect(await tasks()).toEqual([]);
	});

	it("отмена во время отправки: add остаётся, remove встаёт за ним", async () => {
		await addWord(db, word("a"));
		const [row] = await tasks();
		if (row?.kind !== "add") throw new Error("нужен add");
		await beginTask(db, row, { term: "run", deck: "Канал › Видео" });
		await deleteWord(db, "a");
		const all = await tasks();
		expect(all.map((t) => t.kind)).toEqual(["add", "remove"]);
		expect(all[1]).toMatchObject({
			kind: "remove",
			item: { deck: "Канал › Видео", term: "run" },
		});
	});

	it("отмена отправленного слова: remove с sentDeck и sentTerm, не с текущим term", async () => {
		await db.words.add(
			word("a", { term: "ran", sentTerm: "run", sentDeck: "Канал › Видео" }),
		);
		await deleteWord(db, "a");
		expect(await tasks()).toEqual([
			expect.objectContaining({
				kind: "remove",
				wordId: "a",
				item: {
					learningCode: "en",
					nativeCode: "ru",
					deck: "Канал › Видео",
					term: "run",
				},
			}),
		]);
	});

	it("отмена отправленного слова гасит его в known из снимка Words, чужие не трогает", async () => {
		await db.words.add(
			word("a", { term: "ran", sentTerm: "run", sentDeck: "Канал › Видео" }),
		);
		const row = (
			lemma: string,
			term: string,
			learning: "en" | "de" = "en",
		) => ({
			learning,
			lemma,
			term,
			source: "words" as const,
			importedAt: 1,
		});
		await db.knownWords.bulkPut([
			row("run", "run"),
			row("ran", "Run"),
			row("walk", "walk"),
			// Я7b: немецкое «run» из профиля de — чужое, остаётся.
			row("run", "run", "de"),
		]);
		await deleteWord(db, "a");
		expect(await db.knownWords.toCollection().primaryKeys()).toEqual([
			["de", "run"],
			["en", "walk"],
		]);
	});

	it("слово без sent* и без очереди — отмена тихая", async () => {
		await db.words.add(word("a"));
		await deleteWord(db, "a");
		expect(await tasks()).toEqual([]);
	});

	it("beginTask пишет sending и sent*; retryTask(false) стирает sent*, (true) оставляет", async () => {
		await addWord(db, word("a"));
		const [row] = await tasks();
		if (row?.kind !== "add") throw new Error("нужен add");
		await beginTask(db, row, { term: "run", deck: "К › В" });
		expect(await db.words.get("a")).toMatchObject({
			sentTerm: "run",
			sentDeck: "К › В",
		});
		await retryTask(db, row, true);
		expect(await db.words.get("a")).toMatchObject({ sentDeck: "К › В" });
		expect(await tasks()).toEqual([
			expect.objectContaining({ sending: false }),
		]);
		await retryTask(db, row, false);
		const stored = await db.words.get("a");
		expect(stored?.sentTerm).toBeUndefined();
		expect(stored?.sentDeck).toBeUndefined();
	});

	it("finishTask пишет exportedAt и удаляет запись; слова нет — не падает", async () => {
		await addWord(db, word("a"));
		const [row] = await tasks();
		if (!row) throw new Error("нужна запись");
		await finishTask(db, row, 777);
		expect((await db.words.get("a"))?.exportedAt).toBe(777);
		expect(await tasks()).toEqual([]);

		await enqueueAdd(db, "ghost", 0);
		const [ghost] = await tasks();
		if (!ghost) throw new Error("нужна запись");
		await finishTask(db, ghost, 1);
		expect(await tasks()).toEqual([]);
	});

	it("dropTask убирает запись", async () => {
		await enqueueAdd(db, "a", 0);
		const [row] = await tasks();
		if (!row) throw new Error("нужна запись");
		await dropTask(db, row);
		expect(await tasks()).toEqual([]);
	});
});

// Отмена ✓, пока `push` в пути: какой файл в итоге уйдёт в Inbox.
describe("отмена во время отправки", () => {
	const meta: VideoMeta = {
		platform: "youtube",
		videoId: "v",
		title: "Видео",
		channel: "Канал",
		durationMs: 0,
	};
	beforeEach(async () => {
		await openVideo(db, meta);
		await addWord(db, word("a"));
		await markReady(db, "a", 0);
	});

	/** Очередь на настоящей БД; `push` ждёт, пока тест не отпустит его своим ответом. */
	function drainOnDb() {
		const sent: string[] = [];
		let release: (res: BridgeResult<{ queued: string }>) => void = () => {};
		let pushing: () => void = () => {};
		const inFlight = new Promise<void>((resolve) => {
			pushing = resolve;
		});
		let hold = true;
		const out: WordsOutbound = {
			push: async (name) => {
				sent.push(`push ${name}`);
				if (!hold) return { ok: true, value: { queued: name } };
				hold = false;
				pushing();
				return new Promise((resolve) => {
					release = resolve;
				});
			},
			remove: async (items) => {
				sent.push(`remove ${items[0]?.term}`);
				return { ok: true, value: { queued: "x.wordsremove" } };
			},
		};
		const { drain } = createOutboxDrain({
			store: {
				next: (now) => nextDue(db, now),
				wordPack: async (wordId) => {
					const row = await db.words.get(wordId);
					return row ? { video: meta, word: row } : null;
				},
				begin: (row, s) => beginTask(db, row, s),
				retry: (row, maybe) => retryTask(db, row, maybe),
				packDraft: (row) => packDraft(db, row),
				finish: (row, at, phrases) => finishTask(db, row, at, phrases),
				drop: (row) => dropTask(db, row),
			},
			out,
			sink: {
				write: (p) => ({
					name: `${p.words[0]?.term}.wordspack`,
					bytes: new Uint8Array([1]),
				}),
			},
			now: () => 1,
		});
		return {
			sent,
			drain,
			inFlight,
			answer: (res: BridgeResult<{ queued: string }>) => release(res),
		};
	}
	const noHost: BridgeResult<{ queued: string }> = {
		ok: false,
		code: "no-host",
		error: "Specified native messaging host not found.",
	};

	it("моста нет, ✓ пока push в пути: мост появился — в Words ничего не уходит", async () => {
		const q = drainOnDb();
		const first = q.drain();
		await q.inFlight;
		await deleteWord(db, "a");
		q.answer(noHost);
		expect(await first).toEqual({ sent: 0, stopped: "no-host" });

		expect(await q.drain()).toEqual({ sent: 0 });
		expect(q.sent).toEqual(["push run.wordspack"]);
		expect(await tasks()).toEqual([]);
	});

	it("ответа нет (comm), ✓ пока push в пути: пакет мог дойти — remove уходит", async () => {
		const q = drainOnDb();
		const first = q.drain();
		await q.inFlight;
		await deleteWord(db, "a");
		q.answer({ ok: false, code: "comm", error: "нет ответа" });
		await first;

		await q.drain();
		expect(q.sent).toEqual(["push run.wordspack", "remove run"]);
		expect(await tasks()).toEqual([]);
	});

	it("пакет дошёл, ✓ пока push в пути: remove уходит за ним", async () => {
		const q = drainOnDb();
		const first = q.drain();
		await q.inFlight;
		await deleteWord(db, "a");
		q.answer({ ok: true, value: { queued: "run.wordspack" } });
		await first;
		await q.drain();
		expect(q.sent).toEqual(["push run.wordspack", "remove run"]);
		expect(await tasks()).toEqual([]);
	});

	it("✓ между выбором записи и beginTask: push не идёт", async () => {
		const [row] = await tasks();
		if (row?.kind !== "add") throw new Error("нужен add");
		await deleteWord(db, "a");
		expect(await beginTask(db, row, { term: "run", deck: "К › В" })).toBe(
			false,
		);
		expect(await tasks()).toEqual([]);
	});
});

// Пакет сбора (М4b).
const peek = (cueId: string, over: Partial<PeekRow> = {}): PeekRow => ({
	key: `youtube:v:${cueId}`,
	videoKey: "youtube:v",
	cueId,
	trackKey: "t",
	text: `Phrase ${cueId}.`,
	startMs: Number(cueId) * 10_000,
	endMs: Number(cueId) * 10_000 + 2000,
	count: 1,
	firstAt: 1,
	lastAt: 1,
	selected: true,
	...over,
});
const line = (over: Partial<AudioLine>): AudioLine => ({
	cueId: "x",
	startMs: 0,
	endMs: 1,
	text: "",
	wordIds: [],
	peekKeys: [],
	...over,
});
const pack = (over: Partial<PackRow> = {}): PackRow => ({
	kind: "pack",
	videoKey: "youtube:v",
	wordIds: [],
	peekKeys: [],
	...over,
});
const sentWord = (id: string, over: Partial<WordRow> = {}) =>
	word(id, {
		sentDeck: "Канал › Видео",
		sentTerm: "run",
		audioKey: "k",
		...over,
	});

describe("enqueuePack", () => {
	it("слово с неотправленным клипом — да, не из плана тоже; без клипа и уже отправленный клип — нет", async () => {
		await db.words.bulkPut([
			word("a", { audioKey: "k1", cueId: "1" }),
			word("b", { cueId: "2", startMs: 20_000, endMs: 21_000 }),
			word("c", {
				audioKey: "k3",
				clipSentKey: "k3",
				cueId: "3",
				startMs: 30_000,
				endMs: 31_000,
			}),
			word("d", {
				audioKey: "k4new",
				clipSentKey: "k4old",
				cueId: "4",
				startMs: 40_000,
				endMs: 41_000,
			}),
		]);
		expect(await enqueuePack(db, "youtube:v", [])).toBe(true);
		expect(await tasks()).toMatchObject([
			{
				kind: "pack",
				videoKey: "youtube:v",
				wordIds: ["a", "d"],
				peekKeys: [],
			},
		]);
	});

	it("фраза без sentDeck уходит и без клипа; с sentDeck — только если в плане с клипом", async () => {
		await db.peeks.bulkPut([
			peek("1"),
			peek("2", { sentDeck: "X · на слух" }),
			peek("3", { sentDeck: "X · на слух", audioKey: "k" }),
			peek("4", { selected: false }),
		]);
		await enqueuePack(db, "youtube:v", [line({ peekKeys: ["youtube:v:3"] })]);
		expect(await tasks()).toMatchObject([
			{ peekKeys: ["youtube:v:1", "youtube:v:3"] },
		]);
	});

	it("реплика со словом — не фраза-карточка", async () => {
		await db.words.put(
			word("a", { audioKey: "k1", cueId: "1", startMs: 10_000, endMs: 12_000 }),
		);
		await db.peeks.put(peek("1"));
		await enqueuePack(db, "youtube:v", [line({ wordIds: ["a"] })]);
		expect(await tasks()).toMatchObject([{ wordIds: ["a"], peekKeys: [] }]);
	});

	it("нечего слать — записи нет; запись встаёт после add", async () => {
		expect(await enqueuePack(db, "youtube:v", [])).toBe(false);
		expect(await tasks()).toEqual([]);
		await addWord(db, word("a", { audioKey: "k" }));
		await enqueuePack(db, "youtube:v", [line({ wordIds: ["a"] })]);
		expect((await tasks()).map((t) => t.kind)).toEqual(["add", "pack"]);
	});
});

describe("packDraft", () => {
	const meta: VideoMeta = {
		platform: "youtube",
		videoId: "v",
		title: "Видео",
		channel: "Канал",
		durationMs: 0,
	};
	beforeEach(async () => {
		await openVideo(db, meta);
	});

	it("слово без sentDeck не уходит; term = sentTerm; клип в черновике", async () => {
		await db.audio.put({
			id: "k",
			bytes: new Uint8Array([1, 2]),
			ext: "m4a",
			createdAt: 1,
		});
		await db.words.bulkPut([
			sentWord("a", { term: "ran" }),
			word("b", { audioKey: "k", cueId: "2", startMs: 20_000, endMs: 21_000 }),
		]);
		const draft = await packDraft(db, pack({ wordIds: ["a", "b"] }));
		expect(draft?.words.map((w) => [w.id, w.term])).toEqual([["a", "run"]]);
		expect(Object.keys(draft?.clips ?? {})).toEqual(["k"]);
	});

	it("удалённое слово и ничего не осталось — null; видео нет — null", async () => {
		expect(await packDraft(db, pack({ wordIds: ["ghost"] }))).toBeNull();
		await db.words.put(sentWord("a"));
		expect(
			await packDraft(db, pack({ videoKey: "youtube:none", wordIds: ["a"] })),
		).toBeNull();
	});

	it("фраза со словом в реплике уже не фраза; перевод берётся из translations", async () => {
		await db.peeks.bulkPut([peek("1"), peek("2")]);
		await db.words.put(
			sentWord("a", { cueId: "2", startMs: 20_000, endMs: 22_000 }),
		);
		await db.translations.put({
			key: "t:p:m:1",
			trackKey: "t",
			provider: "anthropic",
			model: "m",
			promptVersion: 1,
			byCue: { "1": { ru: "Фраза один." } },
			batches: [],
		} as never);
		const draft = await packDraft(
			db,
			pack({ peekKeys: ["youtube:v:1", "youtube:v:2"] }),
		);
		expect(draft?.peekKeys).toEqual(["youtube:v:1"]);
		expect(draft?.phrases[0]?.translation).toBe("Фраза один.");
	});
});

// Я7a: пакет сбора — в профиль изучаемого языка слов и фраз.
describe("пакет сбора по изучаемому языку (Я7a)", () => {
	const de = "youtube:v:de.human";
	const meta: VideoMeta = {
		platform: "youtube",
		videoId: "v",
		title: "Видео",
		channel: "Канал",
		durationMs: 0,
	};

	it("немецкие слова и фразы — пачка с learning: de; английская — без поля", async () => {
		await db.words.put(word("a", { audioKey: "k1", learning: "de" }));
		await db.peeks.put(peek("3", { trackKey: de }));
		expect(await enqueuePack(db, "youtube:v", [])).toBe(true);
		expect(await tasks()).toMatchObject([
			{
				kind: "pack",
				wordIds: ["a"],
				peekKeys: ["youtube:v:3"],
				learning: "de",
			},
		]);
		await db.outbox.clear();
		await db.words.put(word("b", { audioKey: "k2", cueId: "2" }));
		await db.words.delete("a");
		await db.peeks.clear();
		await enqueuePack(db, "youtube:v", []);
		const [row] = await tasks();
		expect(row).toMatchObject({ wordIds: ["b"] });
		expect(row && "learning" in row).toBe(false);
	});

	it("слова двух языков в серии — две пачки, каждая со своими словами и фразами", async () => {
		await db.words.bulkPut([
			word("a", { audioKey: "k1", learning: "de" }),
			word("b", { audioKey: "k2", cueId: "2", startMs: 20_000, endMs: 21_000 }),
		]);
		await db.peeks.bulkPut([
			peek("3", { trackKey: de }),
			peek("4", { trackKey: "youtube:v:en.human" }),
		]);
		await enqueuePack(db, "youtube:v", []);
		expect(await tasks()).toMatchObject([
			{ wordIds: ["a"], peekKeys: ["youtube:v:3"], learning: "de" },
			{ wordIds: ["b"], peekKeys: ["youtube:v:4"] },
		]);
	});

	it("packDraft берёт только слова своего изучаемого языка; старая запись без learning — английские", async () => {
		await openVideo(db, meta);
		await db.words.bulkPut([
			sentWord("a", { learning: "de", sentTerm: "Zeile" }),
			sentWord("b"),
		]);
		const german = await packDraft(
			db,
			pack({ wordIds: ["a", "b"], learning: "de" }),
		);
		expect(german?.words.map((w) => w.id)).toEqual(["a"]);
		const old = await packDraft(db, pack({ wordIds: ["a", "b"] }));
		expect(old?.words.map((w) => w.id)).toEqual(["b"]);
	});
});

describe("finishTask и очередь с pack", () => {
	it("pack: фразам — exportedAt и sentDeck, остальным и словам — ничего; запись удалена", async () => {
		await db.words.put(word("a"));
		await db.peeks.bulkPut([peek("1"), peek("2")]);
		await db.outbox.add(pack({ peekKeys: ["youtube:v:1"] }));
		const [row] = await tasks();
		if (!row) throw new Error("нужна запись");
		await db.words.update("a", { audioKey: "k" });
		await finishTask(db, row, 55, {
			peekKeys: ["youtube:v:1"],
			deck: "Канал › Видео · на слух",
			wordIds: ["a"],
		});
		expect((await db.words.get("a"))?.clipSentKey).toBe("k");
		expect(await db.peeks.get("youtube:v:1")).toMatchObject({
			exportedAt: 55,
			sentDeck: "Канал › Видео · на слух",
		});
		expect((await db.peeks.get("youtube:v:2"))?.exportedAt).toBeUndefined();
		expect((await db.words.get("a"))?.exportedAt).toBeUndefined();
		expect(await tasks()).toEqual([]);
	});

	it("nextDue отдаёт pack сразу, но не обходит неготовый add", async () => {
		await db.outbox.add(pack());
		expect((await nextDue(db, 0))?.kind).toBe("pack");
		await db.outbox.clear();
		await addWord(db, word("a"));
		await db.outbox.add(pack());
		expect(await nextDue(db, Date.now())).toBeNull();
	});

	it("deleteWord не трогает pack", async () => {
		await addWord(db, word("a"));
		await db.outbox.add(pack({ wordIds: ["a"] }));
		await deleteWord(db, "a");
		expect((await tasks()).map((t) => t.kind)).toEqual(["pack"]);
	});
});

describe("forgetGoneFromWords: Words — главный", () => {
	const CHANGED = 1000;
	const sent = (id: string, term: string, over: Partial<WordRow> = {}) =>
		word(id, {
			term,
			sentTerm: term,
			sentDeck: "YouTube",
			exportedAt: 500,
			...over,
		});

	it("ушло в Words и там удалено — убираем, отмену в Words не ставим", async () => {
		await db.words.bulkPut([
			sent("gone", "Defense"),
			sent("kept", "think"),
			word("local", { term: "local" }),
		]);
		const n = await forgetGoneFromWords(db, new Set(["think"]), CHANGED);
		expect(n).toBe(1);
		expect((await db.words.toArray()).map((w) => w.id).sort()).toEqual([
			"kept",
			"local",
		]);
		expect(await tasks()).toEqual([]);
	});

	it("в очереди отправки или доставлено позже снимка — не трогаем", async () => {
		await db.words.bulkPut([
			sent("queued", "run"),
			sent("late", "walk", { exportedAt: CHANGED + 1 }),
		]);
		await db.outbox.add({
			kind: "add",
			wordId: "queued",
			readyAt: 0,
			sending: true,
		});
		expect(await forgetGoneFromWords(db, new Set(), CHANGED)).toBe(0);
		expect(await db.words.count()).toBe(2);
	});

	it("по профилю языка слова (Я7b): удалённое в de уходит, английское сверяется с en", async () => {
		await db.words.bulkPut([
			sent("de-gone", "Zeile", { learning: "de" }),
			sent("de-kept", "Haus", { learning: "de" }),
			sent("en-kept", "run"),
			sent("en-gone", "walk"),
		]);
		const n = await forgetGoneFromWords(
			db,
			{ en: new Set(["run"]), de: new Set(["haus"]) },
			CHANGED,
		);
		expect(n).toBe(2);
		expect((await db.words.toArray()).map((w) => w.id).sort()).toEqual([
			"de-kept",
			"en-kept",
		]);
	});

	it("профиля de в снимке нет — немецкие слова не трогаем", async () => {
		await db.words.bulkPut([
			sent("de", "Zeile", { learning: "de" }),
			sent("en", "walk"),
		]);
		expect(
			await forgetGoneFromWords(db, { en: new Set(["walk"]) }, CHANGED),
		).toBe(0);
		expect(await db.words.count()).toBe(2);
	});
});
