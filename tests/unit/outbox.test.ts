import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WordRow } from "../../src/core/collection";
import { deckFullName, READY_DELAY_MS } from "../../src/core/outbox";
import type { VideoMeta } from "../../src/core/video";
import { addWord, deleteWord } from "../../src/db/library";
import {
	beginTask,
	dropTask,
	enqueueAdd,
	finishTask,
	markReady,
	nextDue,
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
