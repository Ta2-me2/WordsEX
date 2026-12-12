import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WordRow } from "../../src/core/collection";
import type { NewPeek } from "../../src/core/diary";
import type { DictEntry } from "../../src/core/dictionary";
import type { BatchMark } from "../../src/core/translation";
import type { TrackRecord, VideoMeta } from "../../src/core/video";
import { ensureDictionary } from "../../src/db/dictionary";
import {
	addUsage,
	addWord,
	audioPlanOf,
	collectExport,
	collectSubtitles,
	deleteWord,
	getAudio,
	getExplanation,
	getLookup,
	getPractice,
	getTrack,
	getTranslation,
	getVideo,
	importKnown,
	knownLemmas,
	markExported,
	notePeek,
	openVideo,
	patchPractice,
	peeksOf,
	putExplanation,
	putLookup,
	putPrepared,
	putTrack,
	putTranslated,
	recentVideos,
	refineWord,
	renameVideo,
	saveClip,
	savedWords,
	setPeekSelected,
	setVideoOffset,
	subtitleTrackLang,
	tracksOf,
	translationsOf,
	updateWordMeaning,
	usageOf,
	usageRowsOf,
	wordsOf,
} from "../../src/db/library";
import { openDb, type WordsDb } from "../../src/db/schema";

let db: WordsDb;
let n = 0;
beforeEach(() => {
	db = openDb(`test-${n++}`);
});
afterEach(() => db.delete());

const episode: VideoMeta = {
	platform: "netflix",
	videoId: "81946364",
	title: "Let You Down",
	show: "Cyberpunk: Edgerunners",
	season: 1,
	episode: 1,
	durationMs: 1_500_000,
};

describe("openVideo", () => {
	it("создаёт запись с ключом platform:videoId", async () => {
		await openVideo(db, episode, 1000);
		expect(await db.videos.get("netflix:81946364")).toEqual({
			...episode,
			key: "netflix:81946364",
			lastOpenedAt: 1000,
		});
	});

	it("повторное открытие сдвигает lastOpenedAt", async () => {
		await openVideo(db, episode, 1000);
		await openVideo(db, episode, 5000);
		expect((await db.videos.get("netflix:81946364"))?.lastOpenedAt).toBe(5000);
		expect(await db.videos.count()).toBe(1);
	});

	it("метаданные частями: пустое не затирает заполненное", async () => {
		// Сначала только длительность (панели ещё нет), потом блок названия без длительности.
		await openVideo(db, {
			platform: "netflix",
			videoId: "1",
			title: "",
			durationMs: 60_000,
		});
		await openVideo(db, {
			platform: "netflix",
			videoId: "1",
			title: "Pilot",
			show: "Show",
			season: 2,
			episode: 5,
			durationMs: 0,
		});
		await openVideo(db, {
			platform: "netflix",
			videoId: "1",
			title: "",
			durationMs: 0,
		});
		expect(await db.videos.get("netflix:1")).toMatchObject({
			title: "Pilot",
			show: "Show",
			season: 2,
			episode: 5,
			durationMs: 60_000,
		});
	});

	it("заполненное заменяет старое: YouTube переименовал видео", async () => {
		const video: VideoMeta = {
			platform: "youtube",
			videoId: "abc",
			title: "Old",
			channel: "Chan",
			durationMs: 1000,
		};
		await openVideo(db, video);
		await openVideo(db, { ...video, title: "New" });
		expect((await db.videos.get("youtube:abc"))?.title).toBe("New");
	});
});

describe("tracks", () => {
	const track: TrackRecord = {
		key: "youtube:abc:en.human",
		videoKey: "youtube:abc",
		trackId: "en.human",
		lang: "en",
		kind: "human",
		cues: [{ id: "0", startMs: 1000, endMs: 2000, text: "[door creaks]\nHi." }],
		fetchedAt: 42,
	};

	it("putTrack → getTrack отдаёт те же фразы", async () => {
		await putTrack(db, track);
		expect(await getTrack(db, "youtube:abc:en.human")).toEqual(track);
	});

	it("нет дорожки — null", async () => {
		expect(await getTrack(db, "youtube:abc:en.cc")).toBeNull();
	});

	it("дорожки видео ищутся по videoKey", async () => {
		await putTrack(db, track);
		await putTrack(db, {
			...track,
			key: "youtube:abc:en.asr",
			trackId: "en.asr",
			kind: "asr",
		});
		await putTrack(db, {
			...track,
			key: "youtube:x:en.human",
			videoKey: "youtube:x",
		});
		expect(
			(await tracksOf(db, "youtube:abc")).map((t) => t.key).sort(),
		).toEqual(["youtube:abc:en.asr", "youtube:abc:en.human"]);
	});
});

describe("translations", () => {
	const head = {
		key: "youtube:abc:en.human:chrome:en-ru:1",
		trackKey: "youtube:abc:en.human",
		provider: "chrome",
		model: "en-ru",
		promptVersion: 1,
	};
	const ru = (text: string) => ({ ru: text, idioms: [] });

	it("нет перевода — null", async () => {
		expect(await getTranslation(db, head.key)).toBeNull();
	});

	it("пачки сливаются в одну запись, в любом порядке", async () => {
		await putTranslated(
			db,
			head,
			{ "2": ru("два") },
			{
				range: ["2", "2"],
				status: "done",
			},
		);
		await putTranslated(
			db,
			head,
			{ "0": ru("ноль"), "1": ru("один") },
			{
				range: ["0", "1"],
				status: "done",
			},
		);
		expect(await getTranslation(db, head.key)).toEqual({
			...head,
			byCue: { "0": ru("ноль"), "1": ru("один"), "2": ru("два") },
			batches: [
				{ range: ["2", "2"], status: "done" },
				{ range: ["0", "1"], status: "done" },
			],
		});
	});

	it("старый перевод с буквальным «\\n» читается с переносом строки", async () => {
		const batch: BatchMark = { range: ["0", "1"], status: "done" };
		await putTranslated(
			db,
			head,
			{ "0": ru("Сэр!\\nЧего?"), "1": ru("один") },
			batch,
		);
		const row = await getTranslation(db, head.key);
		expect(row?.byCue["0"]?.ru).toBe("Сэр!\nЧего?");
		expect(row?.byCue["1"]?.ru).toBe("один");
		const [listed] = await translationsOf(db, head.trackKey);
		expect(listed?.byCue["0"]?.ru).toBe("Сэр!\nЧего?");
	});

	it("та же пачка ещё раз — не дублируется, перевод обновляется", async () => {
		const batch: BatchMark = { range: ["0", "0"], status: "done" };
		await putTranslated(db, head, { "0": ru("старое") }, batch);
		await putTranslated(db, head, { "0": ru("новое") }, batch);
		const row = await getTranslation(db, head.key);
		expect(row?.batches).toHaveLength(1);
		expect(row?.byCue["0"]?.ru).toBe("новое");
	});

	const prep = {
		glossary: [{ en: "Joey", ru: "Джоуи" }],
		characters: [{ name: "Joey", gender: "m" as const }],
		synopsis: "Друзья в кафе.",
	};

	it("подготовка до перевода — запись с пустыми переводами", async () => {
		await putPrepared(db, head, prep);
		expect(await getTranslation(db, head.key)).toEqual({
			...head,
			...prep,
			byCue: {},
			batches: [],
		});
	});

	it("подготовка не затирает переводы, переводы — подготовку", async () => {
		const batch: BatchMark = { range: ["0", "0"], status: "done" };
		await putTranslated(db, head, { "0": ru("ноль") }, batch);
		await putPrepared(db, head, prep);
		await putTranslated(
			db,
			head,
			{ "1": ru("один") },
			{
				range: ["1", "1"],
				status: "done",
			},
		);
		const row = await getTranslation(db, head.key);
		expect(row).toMatchObject(prep);
		expect(Object.keys(row?.byCue ?? {})).toEqual(["0", "1"]);
		expect(row?.batches).toHaveLength(2);
	});
});

describe("схема", () => {
	it("БД версии 1 открывается как текущая без потерь", async () => {
		const name = `upgrade-${n++}`;
		const v1 = new Dexie(name);
		v1.version(1).stores({
			videos: "key, lastOpenedAt",
			tracks: "key, videoKey",
		});
		await v1.table("videos").put({ ...episode, key: "netflix:81946364" });
		v1.close();

		const v2 = openDb(name);
		expect((await v2.videos.get("netflix:81946364"))?.show).toBe(
			"Cyberpunk: Edgerunners",
		);
		expect(await v2.translations.count()).toBe(0);
		expect(v2.verno).toBe(14);
		await v2.delete();
	});

	it("БД версии 2 открывается как текущая: переводы на месте, usage пустая", async () => {
		const name = `upgrade-${n++}`;
		const v2 = new Dexie(name);
		v2.version(1).stores({
			videos: "key, lastOpenedAt",
			tracks: "key, videoKey",
		});
		v2.version(2).stores({ translations: "key, trackKey" });
		await v2.table("translations").put({ key: "t", trackKey: "k", byCue: {} });
		v2.close();

		const v3 = openDb(name);
		expect(await v3.translations.get("t")).toMatchObject({ trackKey: "k" });
		expect(await v3.usage.count()).toBe(0);
		expect(v3.verno).toBe(14);
		await v3.delete();
	});

	it("БД версии 3 открывается как текущая: usage на месте, словаря ещё нет", async () => {
		const name = `upgrade-${n++}`;
		const v3 = new Dexie(name);
		v3.version(1).stores({
			videos: "key, lastOpenedAt",
			tracks: "key, videoKey",
		});
		v3.version(2).stores({ translations: "key, trackKey" });
		v3.version(3).stores({ usage: "++id, videoKey, at" });
		await v3.table("usage").add({ videoKey: "v", at: 1 });
		v3.close();

		const v4 = openDb(name);
		expect(await v4.usage.count()).toBe(1);
		expect(await v4.dictionary.count()).toBe(0);
		expect(await v4.meta.get("dictionary")).toBeUndefined();
		expect(v4.verno).toBe(14);
		await v4.delete();
	});
});

describe("схема 4 → 5", () => {
	it("БД версии 4 открывается как версия 5: словарь на месте, кэши слоя 2 пустые", async () => {
		const name = `upgrade-${n++}`;
		const v4 = new Dexie(name);
		v4.version(1).stores({
			videos: "key, lastOpenedAt",
			tracks: "key, videoKey",
		});
		v4.version(2).stores({ translations: "key, trackKey" });
		v4.version(3).stores({ usage: "++id, videoKey, at" });
		v4.version(4).stores({ dictionary: "lemma", forms: "form", meta: "key" });
		await v4.table("dictionary").put({ lemma: "run", pos: [], senses: [] });
		v4.close();

		const v5 = openDb(name);
		expect(await v5.dictionary.get("run")).toMatchObject({ lemma: "run" });
		expect(await v5.lookups.count()).toBe(0);
		expect(await v5.explanations.count()).toBe(0);
		expect(v5.verno).toBe(14);
		await v5.delete();
	});
});

describe("кэш слоя 2", () => {
	it("значение в сцене и объяснение: запись, чтение по ключу, нет — null", async () => {
		const lookup = {
			key: "a",
			lemma: "run",
			meaningInContext: "руководил",
			model: "m",
			createdAt: 1,
		};
		await putLookup(db, lookup);
		expect(await getLookup(db, "a")).toEqual(lookup);
		expect(await getLookup(db, "b")).toBeNull();
		const explanation = { key: "e", text: "Т.", model: "m", createdAt: 2 };
		await putExplanation(db, explanation);
		expect(await getExplanation(db, "e")).toEqual(explanation);
		expect(await getExplanation(db, "a")).toBeNull();
	});
});

describe("usage", () => {
	const row = (videoKey: string, tokensIn: number, costUsd: number) => ({
		videoKey,
		kind: "batch" as const,
		provider: "anthropic",
		model: "claude-haiku-5-5",
		tokensIn,
		tokensOut: 10,
		costUsd,
		at: 1,
	});

	it("итог серии — сумма её запросов, чужая серия не считается", async () => {
		await addUsage(db, row("netflix:1", 100, 0.001));
		await addUsage(db, row("netflix:1", 200, 0.002));
		await addUsage(db, row("netflix:2", 999, 1));
		const total = await usageOf(db, "netflix:1");
		expect(total).toMatchObject({ requests: 2, tokensIn: 300, tokensOut: 20 });
		expect(total.costUsd).toBeCloseTo(0.003, 6);
	});

	it("одинаковые запросы — разные строки", async () => {
		await addUsage(db, row("netflix:1", 100, 0.001));
		await addUsage(db, row("netflix:1", 100, 0.001));
		expect(await db.usage.count()).toBe(2);
	});

	it("серия без запросов — нули", async () => {
		expect(await usageOf(db, "youtube:x")).toEqual({
			requests: 0,
			tokensIn: 0,
			tokensOut: 0,
			costUsd: 0,
		});
	});

	it("getVideo — запись видео или null", async () => {
		await openVideo(db, episode, 1000);
		expect((await getVideo(db, "netflix:81946364"))?.title).toBe(
			"Let You Down",
		);
		expect(await getVideo(db, "netflix:0")).toBeNull();
	});
});

describe("чтения для сравнения провайдеров (этап 12)", () => {
	const head = (trackKey: string, provider: string) => ({
		key: `${trackKey}:${provider}:m:1`,
		trackKey,
		provider,
		model: "m",
		promptVersion: 1,
	});
	const mark = (id: string): BatchMark => ({ range: [id, id], status: "done" });

	it("translationsOf — все провайдеры дорожки, чужая дорожка не попадает", async () => {
		const ru = { 0: { ru: "x", idioms: [] } };
		await putTranslated(
			db,
			head("youtube:a:en.human", "anthropic"),
			ru,
			mark("0"),
		);
		await putTranslated(
			db,
			head("youtube:a:en.human", "gemini"),
			ru,
			mark("0"),
		);
		await putTranslated(
			db,
			head("youtube:b:en.human", "gemini"),
			ru,
			mark("0"),
		);
		expect(
			(await translationsOf(db, "youtube:a:en.human"))
				.map((r) => r.provider)
				.sort(),
		).toEqual(["anthropic", "gemini"]);
	});

	it("usageRowsOf — строки видео с провайдером и моделью", async () => {
		const row = (videoKey: string, provider: string) => ({
			videoKey,
			kind: "batch" as const,
			provider,
			model: "m",
			tokensIn: 1,
			tokensOut: 1,
			costUsd: 0,
			at: 1,
		});
		await addUsage(db, row("youtube:a", "anthropic"));
		await addUsage(db, row("youtube:a", "gemini"));
		await addUsage(db, row("youtube:b", "gemini"));
		expect(
			(await usageRowsOf(db, "youtube:a")).map((r) => r.provider).sort(),
		).toEqual(["anthropic", "gemini"]);
	});

	it("recentVideos — новые сверху", async () => {
		await openVideo(db, { ...episode, videoId: "1" }, 1000);
		await openVideo(db, { ...episode, videoId: "2" }, 3000);
		await openVideo(db, { ...episode, videoId: "3" }, 2000);
		expect((await recentVideos(db)).map((v) => v.videoId)).toEqual([
			"2",
			"3",
			"1",
		]);
		expect(await recentVideos(db, 1)).toHaveLength(1);
	});
});

describe("схема 5 → 6", () => {
	it("БД версии 5 открывается как версия 6: данные на месте, слов нет", async () => {
		const name = `upgrade-${n++}`;
		const v5 = new Dexie(name);
		v5.version(1).stores({
			videos: "key, lastOpenedAt",
			tracks: "key, videoKey",
		});
		v5.version(2).stores({ translations: "key, trackKey" });
		v5.version(3).stores({ usage: "++id, videoKey, at" });
		v5.version(4).stores({ dictionary: "lemma", forms: "form", meta: "key" });
		v5.version(5).stores({ lookups: "key, createdAt", explanations: "key" });
		await v5.table("explanations").put({ key: "e", text: "Т.", model: "m" });
		v5.close();

		const v6 = openDb(name);
		expect(await v6.explanations.get("e")).toMatchObject({ text: "Т." });
		expect(await v6.words.count()).toBe(0);
		expect(v6.verno).toBe(14);
		await v6.delete();
	});
});

describe("схема 6 → 7", () => {
	it("БД версии 6 открывается как версия 7: слова на месте, дневник пуст", async () => {
		const name = `upgrade-${n++}`;
		const v6 = new Dexie(name);
		v6.version(1).stores({
			videos: "key, lastOpenedAt",
			tracks: "key, videoKey",
		});
		v6.version(2).stores({ translations: "key, trackKey" });
		v6.version(3).stores({ usage: "++id, videoKey, at" });
		v6.version(4).stores({ dictionary: "lemma", forms: "form", meta: "key" });
		v6.version(5).stores({ lookups: "key, createdAt", explanations: "key" });
		v6.version(6).stores({ words: "id, videoKey, createdAt" });
		await v6.table("words").put({ id: "w", videoKey: "v", createdAt: 1 });
		v6.close();

		const v7 = openDb(name);
		expect(await v7.words.get("w")).toMatchObject({ videoKey: "v" });
		expect(await v7.peeks.count()).toBe(0);
		expect(v7.verno).toBe(14);
		await v7.delete();
	});
});

describe("дневник (F7)", () => {
	const VIDEO = "netflix:81946364";
	const peek = (patch: Partial<NewPeek> = {}): NewPeek => ({
		videoKey: VIDEO,
		cueId: "7",
		trackKey: `${VIDEO}:en.human`,
		text: "Tyler ran away.",
		startMs: 1000,
		endMs: 3000,
		...patch,
	});

	it("первое нажатие создаёт отмеченную строку со счётчиком 1", async () => {
		await notePeek(db, peek(), 100);
		expect(await db.peeks.get(`${VIDEO}:7`)).toEqual({
			...peek(),
			key: `${VIDEO}:7`,
			count: 1,
			firstAt: 100,
			lastAt: 100,
			selected: true,
		});
	});

	it("следующее нажатие: +1, новое `lastAt`, прежнее `firstAt`", async () => {
		await notePeek(db, peek(), 100);
		await notePeek(db, peek(), 200);
		expect(await db.peeks.get(`${VIDEO}:7`)).toMatchObject({
			count: 2,
			firstAt: 100,
			lastAt: 200,
		});
	});

	it("снятая галочка переживает новое нажатие", async () => {
		await notePeek(db, peek());
		await setPeekSelected(db, `${VIDEO}:7`, false);
		await notePeek(db, peek());
		expect(await db.peeks.get(`${VIDEO}:7`)).toMatchObject({
			count: 2,
			selected: false,
		});
	});

	it("фразы серии идут по времени, чужая серия не видна", async () => {
		await notePeek(db, peek({ cueId: "9", startMs: 9000 }));
		await notePeek(db, peek({ cueId: "1", startMs: 1000 }));
		await notePeek(db, peek({ videoKey: "youtube:other" }));
		expect((await peeksOf(db, VIDEO)).map((row) => row.cueId)).toEqual([
			"1",
			"9",
		]);
	});

	it("параллельные нажатия не теряются", async () => {
		await Promise.all(Array.from({ length: 10 }, () => notePeek(db, peek())));
		expect(await db.peeks.get(`${VIDEO}:7`)).toMatchObject({ count: 10 });
	});
});

describe("коллекция слов (F6)", () => {
	const word = (patch: Partial<WordRow>): WordRow => ({
		id: "w",
		videoKey: "netflix:81946364",
		learning: "en",
		cueId: "1",
		startMs: 1000,
		endMs: 3000,
		term: "ran",
		lemmas: ["run"],
		meaning: "бегать",
		generalMeanings: ["бегать"],
		example: "Tyler ran away.",
		createdAt: 1,
		...patch,
	});

	it("слова серии идут по времени, чужая серия не видна", async () => {
		await addWord(db, word({ id: "b", startMs: 9000 }));
		await addWord(db, word({ id: "a", startMs: 1000 }));
		await addWord(db, word({ id: "x", videoKey: "youtube:other" }));
		expect((await wordsOf(db, "netflix:81946364")).map((w) => w.id)).toEqual([
			"a",
			"b",
		]);
	});

	it("правка меняет только значение; удаление убирает слово", async () => {
		await addWord(db, word({ id: "a", exportedAt: 5 }));
		await updateWordMeaning(db, "a", "бежал");
		expect(await db.words.get("a")).toEqual(
			word({ id: "a", exportedAt: 5, meaning: "бежал" }),
		);
		// Ответ LLM не затирает правку: значение уже не то, что было при сохранении.
		const patch = { term: "see", lemma: "see", meaning: "видеть" };
		await refineWord(db, "a", "другое", patch);
		expect((await db.words.get("a"))?.meaning).toBe("бежал");
		await refineWord(db, "a", "бежал", patch);
		expect(await db.words.get("a")).toMatchObject({
			term: "see",
			meaning: "видеть",
			lemmas: expect.arrayContaining(["see"]),
		});
		const lemmas = (await db.words.get("a"))?.lemmas.length;
		await refineWord(db, "a", "видеть", patch);
		expect((await db.words.get("a"))?.lemmas).toHaveLength(lemmas ?? 0);
		await deleteWord(db, "a");
		expect(await db.words.count()).toBe(0);
	});

	it("savedWords: новые сверху, только id и леммы", async () => {
		await addWord(db, word({ id: "a", createdAt: 1 }));
		await addWord(db, word({ id: "b", createdAt: 2 }));
		const saved = await savedWords(db);
		expect(saved.map((w) => w.id)).toEqual(["b", "a"]);
		expect(saved[0]).toEqual({ id: "b", lemmas: word({}).lemmas });
	});

	it("savedWords: язык слова — у неанглийских (Я8a)", async () => {
		await addWord(db, word({ id: "a", createdAt: 1 }));
		await addWord(db, word({ id: "b", createdAt: 2, learning: "de" }));
		const saved = await savedWords(db);
		expect(saved.map((w) => w.learning)).toEqual(["de", undefined]);
		expect(saved[1]).not.toHaveProperty("learning");
	});
});

describe("экспорт серии (F6, F7)", () => {
	const VIDEO = "netflix:81946364";
	const TRACK = `${VIDEO}:en.human`;
	const OTHER = `${VIDEO}:en.cc`;
	const word = (patch: Partial<WordRow>): WordRow => ({
		id: "w",
		videoKey: VIDEO,
		learning: "en",
		cueId: "1",
		startMs: 1000,
		endMs: 3000,
		term: "run",
		lemmas: ["run"],
		meaning: "бегать",
		generalMeanings: [],
		example: "Tyler ran away.",
		createdAt: 1,
		...patch,
	});
	const peek = (cueId: string, startMs: number, trackKey = TRACK): NewPeek => ({
		videoKey: VIDEO,
		cueId,
		trackKey,
		text: `Line ${cueId}.`,
		startMs,
		endMs: startMs + 2000,
	});
	const translated = (trackKey: string, ru: string) =>
		putTranslated(
			db,
			{
				key: `${trackKey}:p:m:1`,
				trackKey,
				provider: "p",
				model: "m",
				promptVersion: 1,
			},
			{ "5": { ru, idioms: [] }, "6": { ru: `${ru}!`, idioms: [] } },
			{ range: ["5", "6"], status: "done" },
		);

	it("видео нет — null", async () => {
		expect(await collectExport(db, "netflix:404")).toBeNull();
	});

	it("перевод фразы берётся из её дорожки", async () => {
		await openVideo(db, episode);
		await translated(TRACK, "человек");
		await translated(OTHER, "cc");
		await notePeek(db, peek("5", 20_000));
		await notePeek(db, peek("6", 30_000, OTHER));
		const draft = await collectExport(db, VIDEO);
		expect(draft?.phrases.map((p) => p.translation)).toEqual([
			"человек",
			"cc!",
		]);
		expect(draft?.video.videoId).toBe("81946364");
	});

	it("снятая фраза и реплика со словом не уходят и статус не получают", async () => {
		await openVideo(db, episode);
		await addWord(db, word({ id: "a", cueId: "1", startMs: 1000 }));
		await notePeek(db, peek("1", 1000));
		await notePeek(db, peek("2", 10_000));
		await notePeek(db, peek("3", 20_000));
		await setPeekSelected(db, `${VIDEO}:3`, false);
		const draft = await collectExport(db, VIDEO);
		expect(draft?.peekKeys).toEqual([`${VIDEO}:2`]);
		await markExported(db, ["a"], draft?.peekKeys ?? [], 99);
		expect((await db.peeks.get(`${VIDEO}:1`))?.exportedAt).toBeUndefined();
		expect((await db.peeks.get(`${VIDEO}:3`))?.exportedAt).toBeUndefined();
		expect((await db.peeks.get(`${VIDEO}:2`))?.exportedAt).toBe(99);
	});

	it("статус только перечисленным: слово, добавленное после черновика, остаётся новым", async () => {
		await openVideo(db, episode);
		await addWord(db, word({ id: "a" }));
		const draft = await collectExport(db, VIDEO);
		await addWord(db, word({ id: "late", startMs: 9000 }));
		await markExported(db, draft?.words.map((w) => w.id) ?? [], [], 50);
		expect((await db.words.get("a"))?.exportedAt).toBe(50);
		expect((await db.words.get("late"))?.exportedAt).toBeUndefined();
	});

	it("после статуса черновик пуст, с all — полный; новое нажатие статус сохраняет", async () => {
		await openVideo(db, episode);
		await addWord(db, word({ id: "a" }));
		await notePeek(db, peek("2", 10_000));
		const first = await collectExport(db, VIDEO);
		await markExported(db, ["a"], first?.peekKeys ?? [], 50);
		const again = await collectExport(db, VIDEO);
		expect(again?.words).toEqual([]);
		expect(again?.phrases).toEqual([]);
		const all = await collectExport(db, VIDEO, true);
		expect(all?.words).toHaveLength(1);
		expect(all?.phrases).toHaveLength(1);
		await notePeek(db, peek("2", 10_000));
		expect((await db.peeks.get(`${VIDEO}:2`))?.exportedAt).toBe(50);
	});

	it("пропавший id не ломает транзакцию", async () => {
		await addWord(db, word({ id: "a" }));
		await markExported(db, ["a", "gone"], ["nope"], 7);
		expect((await db.words.get("a"))?.exportedAt).toBe(7);
	});
});

describe("схема 7 → 8", () => {
	it("БД версии 7 открывается как версия 8: дневник на месте, клипов нет", async () => {
		const name = `upgrade-${n++}`;
		const v7 = new Dexie(name);
		v7.version(1).stores({
			videos: "key, lastOpenedAt",
			tracks: "key, videoKey",
		});
		v7.version(2).stores({ translations: "key, trackKey" });
		v7.version(3).stores({ usage: "++id, videoKey, at" });
		v7.version(4).stores({ dictionary: "lemma", forms: "form", meta: "key" });
		v7.version(5).stores({ lookups: "key, createdAt", explanations: "key" });
		v7.version(6).stores({ words: "id, videoKey, createdAt" });
		v7.version(7).stores({ peeks: "key, videoKey" });
		await v7.table("peeks").put({ key: "v:1", videoKey: "v" });
		v7.close();

		const v8 = openDb(name);
		expect(await v8.peeks.get("v:1")).toMatchObject({ videoKey: "v" });
		expect(await v8.audio.count()).toBe(0);
		expect(v8.verno).toBe(14);
		await v8.delete();
	});
});

describe("клипы фраз (F8)", () => {
	const VIDEO = "netflix:81946364";
	const word = (patch: Partial<WordRow>): WordRow => ({
		id: "w",
		videoKey: VIDEO,
		learning: "en",
		cueId: "1",
		startMs: 1000,
		endMs: 3000,
		term: "run",
		lemmas: ["run"],
		meaning: "бегать",
		generalMeanings: [],
		example: "Tyler ran away.",
		createdAt: 1,
		...patch,
	});
	const peek = (cueId: string, startMs: number): NewPeek => ({
		videoKey: VIDEO,
		cueId,
		trackKey: `${VIDEO}:en.human`,
		text: `Line ${cueId}.`,
		startMs,
		endMs: startMs + 2000,
	});
	const clip = (id: string, bytes = [1, 2, 3]) => ({
		id,
		bytes: Uint8Array.from(bytes),
		ext: "m4a" as const,
		seconds: 2.4,
		createdAt: 5,
	});

	it("saveClip: клип в audio, audioKey только у перечисленных", async () => {
		await addWord(db, word({ id: "a" }));
		await addWord(
			db,
			word({ id: "b", cueId: "8", startMs: 8000, endMs: 9000 }),
		);
		await notePeek(db, peek("5", 5000));
		await notePeek(db, peek("6", 9000));
		await saveClip(db, clip("c1"), ["a"], [`${VIDEO}:5`]);
		expect((await db.audio.get("c1"))?.bytes).toEqual(Uint8Array.of(1, 2, 3));
		expect((await db.words.get("a"))?.audioKey).toBe("c1");
		expect((await db.words.get("b"))?.audioKey).toBeUndefined();
		expect((await db.peeks.get(`${VIDEO}:5`))?.audioKey).toBe("c1");
		expect((await db.peeks.get(`${VIDEO}:6`))?.audioKey).toBeUndefined();
	});

	it("новое нажатие дневника audioKey не стирает", async () => {
		await notePeek(db, peek("5", 5000));
		await saveClip(db, clip("c1"), [], [`${VIDEO}:5`]);
		await notePeek(db, peek("5", 5000));
		const row = await db.peeks.get(`${VIDEO}:5`);
		expect(row?.audioKey).toBe("c1");
		expect(row?.count).toBe(2);
	});

	it("audioPlanOf: после saveClip строка пропадает из плана", async () => {
		await addWord(db, word({ id: "a" }));
		await notePeek(db, peek("5", 5000));
		expect((await audioPlanOf(db, VIDEO)).map((l) => l.cueId)).toEqual([
			"1",
			"5",
		]);
		await saveClip(db, clip("c1"), ["a"], []);
		expect((await audioPlanOf(db, VIDEO)).map((l) => l.cueId)).toEqual(["5"]);
	});

	it("collectExport: клипы только отобранных слов и фраз", async () => {
		await openVideo(db, episode);
		await addWord(db, word({ id: "a" }));
		await addWord(
			db,
			word({ id: "b", cueId: "8", startMs: 8000, endMs: 9000, exportedAt: 2 }),
		);
		await notePeek(db, peek("5", 5000));
		await saveClip(db, clip("c1", [1]), ["a"], []);
		await saveClip(db, clip("c2", [2]), ["b"], []);
		await saveClip(db, clip("c3", [3]), [], [`${VIDEO}:5`]);
		const draft = await collectExport(db, VIDEO);
		expect(Object.keys(draft?.clips ?? {}).sort()).toEqual(["c1", "c3"]);
		expect(draft?.clips.c1?.bytes).toEqual(Uint8Array.of(1));
		expect(draft?.clips.c1?.ext).toBe("m4a");
		expect(
			Object.keys((await collectExport(db, VIDEO, true))?.clips ?? {}).sort(),
		).toEqual(["c1", "c2", "c3"]);
	});

	it("getAudio: клип или null", async () => {
		await saveClip(db, clip("c1", [7]), [], []);
		expect((await getAudio(db, "c1"))?.bytes).toEqual(Uint8Array.of(7));
		expect(await getAudio(db, "нет")).toBeNull();
	});

	it("deleteWord: клип, больше ничей, удаляется; общий остаётся", async () => {
		await addWord(db, word({ id: "a" }));
		await addWord(db, word({ id: "b", term: "ran" }));
		await addWord(
			db,
			word({ id: "c", cueId: "9", startMs: 9000, endMs: 10000 }),
		);
		await saveClip(db, clip("shared"), ["a", "b"], []);
		await saveClip(db, clip("own"), ["c"], []);
		await deleteWord(db, "a");
		expect(await db.audio.get("shared")).toBeDefined();
		await deleteWord(db, "b");
		expect(await db.audio.get("shared")).toBeUndefined();
		await deleteWord(db, "c");
		expect(await db.audio.get("own")).toBeUndefined();
	});

	it("deleteWord: клип, нужный фразе дневника, остаётся", async () => {
		await addWord(db, word({ id: "a" }));
		await notePeek(db, peek("1", 1000));
		await saveClip(db, clip("c1"), ["a"], [`${VIDEO}:1`]);
		await deleteWord(db, "a");
		expect(await db.audio.get("c1")).toBeDefined();
	});
});

describe("схема 8 → 9", () => {
	it("БД версии 8 открывается как версия 9: клипы на месте, known пустая", async () => {
		const name = `upgrade-${n++}`;
		const v8 = new Dexie(name);
		v8.version(1).stores({
			videos: "key, lastOpenedAt",
			tracks: "key, videoKey",
		});
		v8.version(2).stores({ translations: "key, trackKey" });
		v8.version(3).stores({ usage: "++id, videoKey, at" });
		v8.version(4).stores({ dictionary: "lemma", forms: "form", meta: "key" });
		v8.version(5).stores({ lookups: "key, createdAt", explanations: "key" });
		v8.version(6).stores({ words: "id, videoKey, createdAt" });
		v8.version(7).stores({ peeks: "key, videoKey" });
		v8.version(8).stores({ audio: "id" });
		await v8.table("audio").put({ id: "a" });
		v8.close();

		const v9 = openDb(name);
		expect(await v9.audio.get("a")).toMatchObject({ id: "a" });
		expect(await v9.knownWords.count()).toBe(0);
		expect(v9.verno).toBe(14);
		await v9.delete();
	});
});

describe("схема 9 → 10", () => {
	it("БД версии 9 открывается как версия 10: known на месте, очередь отправки пуста", async () => {
		const name = `upgrade-${n++}`;
		const v9 = new Dexie(name);
		v9.version(1).stores({
			videos: "key, lastOpenedAt",
			tracks: "key, videoKey",
		});
		v9.version(2).stores({ translations: "key, trackKey" });
		v9.version(3).stores({ usage: "++id, videoKey, at" });
		v9.version(4).stores({ dictionary: "lemma", forms: "form", meta: "key" });
		v9.version(5).stores({ lookups: "key, createdAt", explanations: "key" });
		v9.version(6).stores({ words: "id, videoKey, createdAt" });
		v9.version(7).stores({ peeks: "key, videoKey" });
		v9.version(8).stores({ audio: "id" });
		v9.version(9).stores({ known: "lemma" });
		await v9.table("known").put({ lemma: "run" });
		v9.close();

		const v10 = openDb(name);
		// Я7b: строки `known` переходят в `knownWords` английскими.
		expect(await v10.knownWords.get(["en", "run"])).toMatchObject({
			lemma: "run",
			learning: "en",
		});
		expect(await v10.outbox.count()).toBe(0);
		expect(v10.verno).toBe(14);
		await v10.delete();
	});
});

describe("схема 10 → 11", () => {
	it("БД версии 10 открывается как версия 11: слова и очередь на месте, practice пуста", async () => {
		const name = `upgrade-${n++}`;
		const v10 = new Dexie(name);
		v10.version(9).stores({
			videos: "key, lastOpenedAt",
			tracks: "key, videoKey",
			translations: "key, trackKey",
			usage: "++id, videoKey, at",
			dictionary: "lemma",
			forms: "form",
			meta: "key",
			lookups: "key, createdAt",
			explanations: "key",
			words: "id, videoKey, createdAt",
			peeks: "key, videoKey",
			audio: "id",
			known: "lemma",
		});
		v10.version(10).stores({ outbox: "++seq, wordId" });
		await v10.table("words").put({ id: "w1", videoKey: "v", createdAt: 1 });
		await v10.table("outbox").add({ kind: "add", wordId: "w1", readyAt: 1 });
		v10.close();

		const v11 = openDb(name);
		expect(await v11.words.get("w1")).toMatchObject({ videoKey: "v" });
		expect(await v11.outbox.count()).toBe(1);
		expect(await v11.practice.count()).toBe(0);
		expect(v11.verno).toBe(14);
		await v11.delete();
	});
});

describe("схема 11 → 12", () => {
	const v11 = (name: string) => {
		const db = new Dexie(name);
		db.version(11).stores({
			videos: "key, lastOpenedAt",
			tracks: "key, videoKey",
			translations: "key, trackKey",
			usage: "++id, videoKey, at",
			dictionary: "lemma",
			forms: "form",
			meta: "key",
			lookups: "key, createdAt",
			explanations: "key",
			words: "id, videoKey, createdAt",
			peeks: "key, videoKey",
			audio: "id",
			known: "lemma",
			outbox: "++seq, wordId",
			practice: "key, updatedAt",
		});
		return db;
	};

	it("БД версии 11 открывается как версия 12: старые слова — английские, `lang` и дневник не тронуты", async () => {
		const name = `upgrade-${n++}`;
		const old = v11(name);
		await old.table("words").bulkPut([
			{ id: "w1", videoKey: "v", createdAt: 1 },
			{ id: "w2", videoKey: "v", createdAt: 2, lang: "en" },
			{ id: "w3", videoKey: "v", createdAt: 3, learning: "de" },
		]);
		const peek = { key: "v:1", videoKey: "v", trackKey: "v:en.human" };
		await old.table("peeks").put(peek);
		old.close();

		const v12 = openDb(name);
		expect(await v12.words.orderBy("id").toArray()).toEqual([
			{ id: "w1", videoKey: "v", createdAt: 1, learning: "en" },
			{ id: "w2", videoKey: "v", createdAt: 2, lang: "en", learning: "en" },
			{ id: "w3", videoKey: "v", createdAt: 3, learning: "de" },
		]);
		expect(await v12.peeks.toArray()).toEqual([peek]);
		expect(v12.verno).toBe(14);
		await v12.delete();
	});
});

describe("схема 12 → 13", () => {
	it("БД версии 12 открывается как версия 13: данные на месте, таблицы словарей языков пусты", async () => {
		const name = `upgrade-${n++}`;
		const old = openDbAt12(name);
		await old
			.table("words")
			.put({ id: "w1", videoKey: "v", createdAt: 1, learning: "en" });
		await old
			.table("dictionary")
			.put({ lemma: "run", pos: ["verb"], senses: [] });
		await old
			.table("meta")
			.put({ key: "dictionary", version: "v1", loadedAt: 1, rows: 1 });
		old.close();

		const v13 = openDb(name);
		expect(v13.verno).toBe(14);
		expect(await v13.words.toArray()).toEqual([
			{ id: "w1", videoKey: "v", createdAt: 1, learning: "en" },
		]);
		expect((await v13.dictionary.get("run"))?.lemma).toBe("run");
		expect((await v13.meta.get("dictionary"))?.version).toBe("v1");
		expect(await v13.langLemmas.count()).toBe(0);
		expect(await v13.langForms.count()).toBe(0);
		await v13.delete();
	});
});

describe("схема 13 → 14", () => {
	it("БД версии 13 открывается как версия 14: известные из known — в knownWords английскими", async () => {
		const name = `upgrade-${n++}`;
		const old = openDbAt12(name);
		old.version(13).stores({
			langLemmas: "[lang+bucket]",
			langForms: "[lang+bucket]",
		});
		await old.table("known").bulkPut([
			{ lemma: "run", term: "ran", source: "words", importedAt: 1 },
			{
				lemma: "see",
				term: "see",
				source: "words",
				importedAt: 1,
				mature: true,
			},
		]);
		old.close();

		const v14 = openDb(name);
		expect(v14.verno).toBe(14);
		expect(v14.tables.map((t) => t.name)).not.toContain("known");
		expect(await v14.knownWords.toArray()).toEqual([
			{
				learning: "en",
				lemma: "run",
				term: "ran",
				source: "words",
				importedAt: 1,
			},
			{
				learning: "en",
				lemma: "see",
				term: "see",
				source: "words",
				importedAt: 1,
				mature: true,
			},
		]);
		await v14.delete();
	});
});

/** Схема v12 как была до Я6. */
function openDbAt12(name: string) {
	const db = new Dexie(name);
	db.version(12).stores({
		videos: "key, lastOpenedAt",
		tracks: "key, videoKey",
		translations: "key, trackKey",
		usage: "++id, videoKey, at",
		dictionary: "lemma",
		forms: "form",
		meta: "key",
		lookups: "key, createdAt",
		explanations: "key",
		words: "id, videoKey, createdAt",
		peeks: "key, videoKey",
		audio: "id",
		known: "lemma",
		outbox: "++seq, wordId",
		practice: "key, updatedAt",
	});
	return db;
}

describe("прогресс Practice (F16)", () => {
	const KEY = "youtube:a:en.human";
	it("нет записи — null", async () =>
		expect(await getPractice(db, KEY)).toBeNull());
	it("правки подряд без ожидания друг друга не теряют", async () => {
		await Promise.all([
			patchPractice(db, KEY, { blur: true }, 1),
			patchPractice(db, KEY, { answer: { key: "a", right: false } }, 2),
			patchPractice(db, KEY, { answer: { key: "a", right: true } }, 3),
		]);
		expect(await getPractice(db, KEY)).toEqual({
			key: KEY,
			updatedAt: 3,
			blur: true,
			lines: [{ key: "a", tries: 2, right: true }],
		});
	});
});

describe("известные слова (F10)", () => {
	const sense = { pos: "verb", gloss: "", ru: ["x"] };
	const seed = () =>
		ensureDictionary(db, "t", async () => ({
			lemmas: {
				run: { pos: ["verb"], senses: [sense] },
				see: { pos: ["verb"], senses: [sense] },
				"give up": { pos: ["verb"], senses: [sense] },
			},
			forms: { ran: ["run"] },
		}));

	it("по языкам (Я7b): у каждого — свой поиск, строки с языком, прежние заменены", async () => {
		await seed();
		await importKnown(db, { words: ["run"], expressions: [] }, 1);
		const asked: string[] = [];
		await importKnown(
			db,
			{
				en: { words: ["ran"], expressions: [] },
				de: { words: ["Hand", "gemacht"], expressions: [] },
			},
			7,
			async (lang, terms): Promise<Record<string, DictEntry[]>> => {
				asked.push(`${lang}: ${terms.join(", ")}`);
				return lang === "de"
					? { gemacht: [{ lemma: "machen", pos: [], senses: [] }] }
					: { ran: [{ lemma: "run", pos: [], senses: [] }] };
			},
		);
		expect(asked).toEqual(["en: ran", "de: Hand, gemacht"]);
		expect(
			(await db.knownWords.toArray()).map((r) => [r.learning, r.lemma, r.term]),
		).toEqual([
			["de", "hand", "Hand"],
			["de", "machen", "gemacht"],
			["en", "run", "ran"],
		]);
		expect(await knownLemmas(db)).toEqual([
			{ lemma: "hand", learning: "de" },
			{ lemma: "machen", learning: "de" },
			{ lemma: "run" },
		]);
	});

	it("леммы по словарю, повторный импорт заменяет всё", async () => {
		await seed();
		await importKnown(db, { words: ["ran"], expressions: ["give up"] }, 5);
		expect((await knownLemmas(db)).map((k) => k.lemma).sort()).toEqual([
			"give up",
			"run",
		]);
		expect(await db.knownWords.get(["en", "run"])).toMatchObject({
			term: "ran",
			source: "words",
			importedAt: 5,
		});
		await importKnown(db, { words: ["see"], expressions: [] }, 6);
		expect(await knownLemmas(db)).toEqual([{ lemma: "see" }]);
	});

	it("выученные в Words (М8) — с mature", async () => {
		await seed();
		await importKnown(
			db,
			{ words: ["ran", "see"], expressions: [], mature: ["see"] },
			5,
		);
		expect(
			(await knownLemmas(db)).sort((a, b) => a.lemma.localeCompare(b.lemma)),
		).toEqual([{ lemma: "run" }, { lemma: "see", mature: true }]);
	});
});

describe("collectSubtitles", () => {
	const video: VideoMeta = {
		platform: "youtube",
		videoId: "abc",
		title: "T",
		channel: "C",
		durationMs: 3000,
	};
	const track: TrackRecord = {
		key: "youtube:abc:en.human",
		videoKey: "youtube:abc",
		trackId: "en.human",
		lang: "en",
		kind: "human",
		cues: [{ id: "0", startMs: 1000, endMs: 3000, text: "Hi." }],
		fetchedAt: 1,
	};

	it("видео нет — null", async () => {
		expect(await collectSubtitles(db, "youtube:abc")).toBeNull();
	});

	it("дорожек нет — пустой список реплик", async () => {
		await openVideo(db, video);
		expect(await collectSubtitles(db, "youtube:abc")).toMatchObject({
			trackId: "",
			lines: [],
		});
	});

	it("дорожка и перевод — реплики с ru", async () => {
		await openVideo(db, video);
		await putTrack(db, track);
		await putTranslated(
			db,
			{
				key: "youtube:abc:en.human:anthropic:m:1",
				trackKey: track.key,
				provider: "anthropic",
				model: "m",
				promptVersion: 1,
			},
			{ "0": { ru: "Привет.", idioms: [] } },
			{ range: ["0", "0"], status: "done" },
		);
		const draft = await collectSubtitles(db, "youtube:abc");
		expect(draft?.trackId).toBe("en.human");
		expect(draft?.lines).toEqual([
			{
				startMs: 1000,
				endMs: 3000,
				lines: [{ speaker: null, text: "Hi." }],
				ru: "Привет.",
			},
		]);
	});
});

describe("collectSubtitles: зелёные и новые слова", () => {
	it("все зелёные — коллекция всех серий и Words; новые — «+» этой серии", async () => {
		await openVideo(db, {
			platform: "youtube",
			videoId: "abc",
			title: "T",
			durationMs: 3000,
		});
		await putTrack(db, {
			key: "youtube:abc:en.human",
			videoKey: "youtube:abc",
			trackId: "en.human",
			lang: "en",
			kind: "human",
			cues: [{ id: "0", startMs: 1000, endMs: 3000, text: "Hi, run away." }],
			fetchedAt: 1,
		});
		const word = (patch: Partial<WordRow>): WordRow => ({
			id: "w",
			videoKey: "youtube:abc",
			learning: "en",
			cueId: "0",
			startMs: 1000,
			endMs: 3000,
			term: "run",
			lemmas: ["run"],
			meaning: "бежать",
			generalMeanings: [],
			example: "Hi, run away.",
			createdAt: 1,
			...patch,
		});
		await addWord(db, word({}));
		await addWord(
			db,
			word({
				id: "x",
				videoKey: "youtube:x",
				term: "away",
				lemmas: ["away"],
				meaning: "прочь",
			}),
		);
		await addWord(
			db,
			word({ id: "y", videoKey: "youtube:x", term: "fly", lemmas: ["fly"] }),
		);
		await db.knownWords.put({
			learning: "en",
			lemma: "hi",
			term: "Hi",
			source: "words",
			importedAt: 1,
		});
		const draft = await collectSubtitles(db, "youtube:abc");
		expect(draft?.marked).toEqual([
			{ term: "Hi", meaning: "", startMs: 1000 },
			{ term: "away", meaning: "прочь", startMs: 1000 },
			{ term: "run", meaning: "бежать", startMs: 1000 },
		]);
		expect(draft?.fresh).toEqual([
			{ term: "run", meaning: "бежать", startMs: 1000 },
		]);
		// Выученные в Words (М8) не зелёные: ни сами, ни отмеченные в Words EX.
		await db.knownWords.bulkPut([
			{
				learning: "en",
				lemma: "hi",
				term: "Hi",
				source: "words",
				importedAt: 2,
				mature: true,
			},
			{
				learning: "en",
				lemma: "away",
				term: "away",
				source: "words",
				importedAt: 2,
				mature: true,
			},
		]);
		expect((await collectSubtitles(db, "youtube:abc"))?.marked).toEqual([
			{ term: "run", meaning: "бежать", startMs: 1000 },
		]);
	});
});

describe("collectSubtitles на языке видео (Я8b)", () => {
	const cueTrack = (
		lang: string,
		text: string,
		fetchedAt = 1,
	): TrackRecord => ({
		key: `youtube:abc:${lang}.human`,
		videoKey: "youtube:abc",
		trackId: `${lang}.human`,
		lang,
		kind: "human",
		cues: [{ id: "0", startMs: 1000, endMs: 3000, text }],
		fetchedAt,
	});
	const word = (patch: Partial<WordRow>): WordRow => ({
		id: "w",
		videoKey: "youtube:abc",
		learning: "de",
		cueId: "0",
		startMs: 1000,
		endMs: 3000,
		term: "Haus",
		lemmas: ["haus"],
		meaning: "дом",
		generalMeanings: [],
		example: "Die Häuser sind alt.",
		createdAt: 1,
		...patch,
	});

	beforeEach(async () => {
		await openVideo(db, {
			platform: "youtube",
			videoId: "abc",
			title: "T",
			durationMs: 3000,
		});
		await putTrack(db, cueTrack("en", "The houses die.", 5));
		await putTrack(db, cueTrack("de", "Die Häuser sind alt.", 1));
	});

	it("немецкая дорожка, слова и словарь — немецкие; английское «die» не зелёное", async () => {
		await addWord(db, word({}));
		await addWord(
			db,
			word({ id: "en", learning: "en", term: "die", lemmas: ["die"] }),
		);
		const asked: [string, string[]][] = [];
		const draft = await collectSubtitles(db, "youtube:abc", "ru", {
			langs: ["de", "en"],
			async find(lang, words) {
				asked.push([lang, words]);
				return { Häuser: [{ lemma: "haus", pos: ["noun"], senses: [] }] };
			},
		});
		expect(draft?.trackId).toBe("de.human");
		expect(draft?.trackLang).toBe("de");
		expect(draft?.lines.map((l) => l.lines[0]?.text)).toEqual([
			"Die Häuser sind alt.",
		]);
		expect(asked.map(([lang]) => lang)).toEqual(["de"]);
		expect(draft?.marked).toEqual([
			{ term: "Haus", meaning: "дом", startMs: 1000 },
		]);
		expect(draft?.fresh.map((t) => t.term)).toEqual(["Haus"]);
	});

	it("без языков — английская, как раньше; немецкие слова в неё не попадают", async () => {
		await addWord(db, word({}));
		const draft = await collectSubtitles(db, "youtube:abc");
		expect(draft?.trackId).toBe("en.human");
		expect(draft).not.toHaveProperty("trackLang");
		expect(draft?.fresh).toEqual([]);
		expect(await subtitleTrackLang(db, "youtube:abc")).toBe("en");
		expect(await subtitleTrackLang(db, "youtube:abc", ["de", "en"])).toBe("de");
	});
});

describe("правка названия и сдвиг (Л6)", () => {
	const page: VideoMeta = {
		platform: "web",
		videoId: "h1",
		title: "",
		show: "Декстер",
		season: 1,
		episode: 1,
		site: "site.test",
		pageUrl: "https://site.test/e/1",
		durationMs: 20_000,
	};

	it("после правки openVideo названия не меняет, lastOpenedAt — меняет", async () => {
		await openVideo(db, page, 1000);
		await renameVideo(db, "web:h1", {
			title: "",
			show: "Dexter",
			season: 1,
			episode: 2,
		});
		await openVideo(db, { ...page, show: "Декстер", episode: 1 }, 5000);
		expect(await db.videos.get("web:h1")).toMatchObject({
			title: "",
			show: "Dexter",
			season: 1,
			episode: 2,
			edited: true,
			lastOpenedAt: 5000,
		});
	});

	it("правка в фильм убирает сериал, сезон и серию — и openVideo их не вернёт", async () => {
		await openVideo(db, page);
		const row = await renameVideo(db, "web:h1", { title: "Мачо и ботан" });
		expect(row.title).toBe("Мачо и ботан");
		for (const field of ["show", "season", "episode"])
			expect(field in row).toBe(false);
		await openVideo(db, page);
		const again = await db.videos.get("web:h1");
		expect(again?.title).toBe("Мачо и ботан");
		expect(again?.show).toBeUndefined();
		expect(again?.episode).toBeUndefined();
	});

	it("правка несуществующего видео — исключение", async () => {
		await expect(renameVideo(db, "web:nope", { title: "X" })).rejects.toThrow(
			"Видео не найдено",
		);
	});

	it("setVideoOffset: число — поле, 0 — поля нет; без записи — ничего", async () => {
		await openVideo(db, page);
		await setVideoOffset(db, "web:h1", 1500);
		expect((await db.videos.get("web:h1"))?.offsetMs).toBe(1500);
		await setVideoOffset(db, "web:h1", 0);
		expect("offsetMs" in ((await db.videos.get("web:h1")) ?? {})).toBe(false);
		await setVideoOffset(db, "web:nope", 100);
		expect(await db.videos.get("web:nope")).toBeUndefined();
	});

	it("collectSubtitles со сдвигом: реплики и новые слова — во времени видео", async () => {
		await openVideo(db, page);
		await setVideoOffset(db, "web:h1", 1000);
		await putTrack(db, {
			key: "web:h1:en.file",
			videoKey: "web:h1",
			trackId: "en.file",
			lang: "en",
			kind: "file",
			cues: [{ id: "0", startMs: 1000, endMs: 3000, text: "Hi, run away." }],
			fetchedAt: 1,
		});
		await addWord(db, {
			id: "w",
			videoKey: "web:h1",
			learning: "en",
			cueId: "0",
			startMs: 1000,
			endMs: 3000,
			term: "run",
			lemmas: ["run"],
			meaning: "бежать",
			generalMeanings: [],
			example: "Hi, run away.",
			createdAt: 1,
		});
		const draft = await collectSubtitles(db, "web:h1");
		expect(draft?.lines[0]).toMatchObject({ startMs: 2000, endMs: 4000 });
		expect(draft?.fresh).toEqual([
			{ term: "run", meaning: "бежать", startMs: 2000 },
		]);
		expect(draft?.marked.find((m) => m.term === "run")?.startMs).toBe(2000);
	});
});
