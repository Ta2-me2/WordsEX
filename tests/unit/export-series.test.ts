import "fake-indexeddb/auto";
import { strFromU8, unzipSync } from "fflate";
import * as v from "valibot";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	type Manifest,
	manifestSchema,
} from "../../src/adapters/words/wordspack-schema";
import { createWordspackSink } from "../../src/adapters/words/wordspack-writer";
import {
	type ExportStore,
	exportEpisode,
	type WordsFile,
} from "../../src/core/export";
import { type VideoMeta, videoKey } from "../../src/core/video";
import { collectExport, markExported, openVideo } from "../../src/db/library";
import { openDb, type WordsDb } from "../../src/db/schema";
import { seedClips, seedSeries, TERMS, wordRow } from "./series-data";

// Критерий «готово» этапа 20: пакет серии (≥ 10 слов, ≥ 5 фраз) собирается из настоящей БД,
// проходит схему, колоды связаны; повторный экспорт берёт только новые.

let db: WordsDb;
let n = 0;
beforeEach(() => {
	db = openDb(`export-${n++}`);
});
afterEach(() => db.delete());

const NETFLIX: VideoMeta = {
	platform: "netflix",
	videoId: "100",
	title: "The Pilot",
	show: "Severance",
	season: 1,
	episode: 3,
	durationMs: 0,
};
const YOUTUBE: VideoMeta = {
	platform: "youtube",
	videoId: "abc123",
	title: "How Trees Bend",
	channel: "Veritasium",
	durationMs: 0,
};

function deps() {
	let id = 0;
	return {
		version: "0.0.0",
		now: () => Date.UTC(2026, 10, 2, 12, 0, 0),
		newId: () => `00000000-0000-4000-8000-${String(++id).padStart(12, "0")}`,
	};
}

/** Экспорт через настоящие БД и писатель; `saved` — файлы, которые дошли до «диска». */
function exporter(key: string) {
	const saved: WordsFile[] = [];
	const store: ExportStore = {
		exportDraft: (k, all) => collectExport(db, k, all),
		markExported: (words, peeks) => markExported(db, words, peeks, 5),
	};
	const sink = createWordspackSink(deps());
	return {
		saved,
		run: (all = false, fail?: Error) =>
			exportEpisode(
				{
					store,
					sink,
					save: async (file) => {
						if (fail) throw fail;
						saved.push(file);
					},
				},
				key,
				all,
			),
	};
}

const manifestOf = (file: WordsFile): Manifest => {
	const raw = unzipSync(file.bytes)["words.json"];
	if (!raw) throw new Error("нет words.json");
	return JSON.parse(strFromU8(raw)) as Manifest;
};

async function seed(video: VideoMeta) {
	const key = videoKey(video.platform, video.videoId);
	await openVideo(db, video);
	await seedSeries(db, key, `${key}:en.human`);
	return key;
}

describe("серия со звуком (этап 23)", () => {
	it("10 слов и 5 фраз, у всех клип: файлы в zip, байты совпадают", async () => {
		const key = await seed(NETFLIX);
		const clips = await seedClips(db, key);
		const file = await exporter(key).run();
		const manifest = manifestOf(file);
		expect(v.safeParse(manifestSchema, manifest).success).toBe(true);
		const zip = unzipSync(file.bytes);

		const words = manifest.entries.filter((e) => e.kind !== "phrase");
		const phrases = manifest.entries.filter((e) => e.kind === "phrase");
		expect(words).toHaveLength(10);
		expect(phrases).toHaveLength(5);
		const stored = [...clips.values()];
		const bytesAt = (clip: { file: string } | undefined) => {
			const bytes = clip ? zip[clip.file] : undefined;
			expect(bytes).toBeDefined();
			return bytes ?? new Uint8Array();
		};
		for (const entry of words) {
			const bytes = bytesAt(entry.exampleAudio as { file: string } | undefined);
			expect(stored.some((s) => Buffer.from(s).equals(bytes))).toBe(true);
			expect(entry.audio).toBeUndefined();
		}
		for (const entry of phrases) {
			const bytes = bytesAt(entry.audio as { file: string } | undefined);
			expect(stored.some((s) => Buffer.from(s).equals(bytes))).toBe(true);
			expect(entry.exampleAudio).toBeUndefined();
		}
	});

	it("слово и фраза одной реплики — один клип, одна запись в zip", async () => {
		const key = await seed(NETFLIX);
		// Реплика «0» есть и у слова `obfuscate`, и в дневнике: карточкой она не становится.
		const clips = await seedClips(db, key);
		expect(await db.audio.count()).toBe(clips.size);
		const lines = await db.words.where("videoKey").equals(key).toArray();
		expect(lines.every((w) => w.audioKey)).toBe(true);
		expect(new Set(lines.map((w) => w.audioKey)).size).toBe(10);
	});

	it("слово без клипа уходит без звука", async () => {
		const key = await seed(NETFLIX);
		await seedClips(db, key);
		await db.words.update("w0", { audioKey: undefined });
		const manifest = manifestOf(await exporter(key).run());
		const word = manifest.entries.find((e) => e.term === "obfuscate");
		expect(word?.exampleAudio).toBeUndefined();
	});
});

describe("серия Netflix", () => {
	it("10 слов и 5 фраз, схема, колоды связаны, перевод на месте", async () => {
		const key = await seed(NETFLIX);
		const { run, saved } = exporter(key);
		const file = await run();
		expect(saved).toHaveLength(1);
		expect(file.name).toBe("Severance S01E03.wordspack");

		const manifest = manifestOf(file);
		expect(v.safeParse(manifestSchema, manifest).success).toBe(true);
		const decks = Object.fromEntries(manifest.decks.map((d) => [d.name, d]));
		expect(Object.keys(decks).sort()).toEqual([
			"S01E03",
			"S01E03 · на слух",
			"Severance",
		]);
		const parent = decks.Severance;
		expect(decks.S01E03?.parentID).toBe(parent?.id);
		expect(decks["S01E03 · на слух"]?.parentID).toBe(parent?.id);

		const words = manifest.entries.filter((e) => e.kind !== "phrase");
		const phrases = manifest.entries.filter((e) => e.kind === "phrase");
		expect(words.map((e) => e.term).sort()).toEqual([...TERMS].sort());
		expect(words.every((e) => e.deckID === decks.S01E03?.id)).toBe(true);
		expect(phrases).toHaveLength(5);
		expect(
			phrases.every((e) => e.deckID === decks["S01E03 · на слух"]?.id),
		).toBe(true);
		expect(phrases.map((e) => e.meaning)).toEqual([
			"Фраза 1.",
			"Фраза 2.",
			"Фраза 3.",
			"Фраза 4.",
			"Фраза 5.",
		]);
		expect(words[0]).toMatchObject({
			transcription: expect.stringMatching(/^\//),
			example: expect.stringContaining("He said"),
			exampleTranslation: expect.stringContaining("Он сказал"),
			source: { label: expect.stringMatching(/^Severance S01E03 · \d+:\d\d$/) },
		});
		expect(unzipSync(file.bytes)["README.txt"]).toBeDefined();
	});

	it("повторный экспорт: нечего, файл не сохраняется", async () => {
		const key = await seed(NETFLIX);
		const { run, saved } = exporter(key);
		await run();
		await expect(run()).rejects.toThrow("Нечего экспортировать");
		expect(saved).toHaveLength(1);
		expect((await collectExport(db, key))?.words).toEqual([]);
	});

	it("новое слово и новая фраза: второй пакет только с ними, колоды те же по именам", async () => {
		const key = await seed(NETFLIX);
		const { run } = exporter(key);
		const first = manifestOf(await run());
		await db.words.add(
			wordRow({
				id: "late",
				videoKey: key,
				cueId: "late",
				startMs: 500_000,
				endMs: 502_000,
				term: "perspicacious",
				createdAt: 9999,
			}),
		);
		await db.peeks.add({
			key: `${key}:late-p`,
			videoKey: key,
			cueId: "late-p",
			trackKey: `${key}:en.human`,
			text: "A new phrase.",
			startMs: 600_000,
			endMs: 602_000,
			count: 1,
			firstAt: 1,
			lastAt: 1,
			selected: true,
		});
		const second = manifestOf(await run());
		expect(second.entries.map((e) => e.term).sort()).toEqual([
			"A new phrase.",
			"perspicacious",
		]);
		const shape = (m: Manifest) =>
			m.decks
				.map((d) => [d.name, m.decks.find((p) => p.id === d.parentID)?.name])
				.sort();
		expect(shape(second)).toEqual(shape(first));
	});

	it("«вместе с экспортированными»: второй пакет содержит всё", async () => {
		const key = await seed(NETFLIX);
		const { run } = exporter(key);
		await run();
		const all = manifestOf(await run(true));
		expect(all.entries).toHaveLength(15);
	});

	it("сбой сохранения: статус не поставлен, повтор берёт всё", async () => {
		const key = await seed(NETFLIX);
		const { run } = exporter(key);
		await expect(run(false, new Error("Invalid filename"))).rejects.toThrow(
			"Invalid filename",
		);
		expect(await db.words.filter((w) => !!w.exportedAt).count()).toBe(0);
		expect(await db.peeks.filter((p) => !!p.exportedAt).count()).toBe(0);
		expect(manifestOf(await run()).entries).toHaveLength(15);
	});
});

describe("видео YouTube", () => {
	it("колоды «Канал › Название», ссылка на момент", async () => {
		const key = await seed(YOUTUBE);
		const manifest = manifestOf(await exporter(key).run());
		expect(manifest.decks.map((d) => d.name).sort()).toEqual([
			"How Trees Bend",
			"How Trees Bend · на слух",
			"Veritasium",
		]);
		for (const entry of manifest.entries)
			expect(entry.source?.url).toMatch(
				/^https:\/\/www\.youtube\.com\/watch\?v=abc123&t=\d+s$/,
			);
	});
});
