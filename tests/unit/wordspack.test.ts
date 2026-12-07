import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { strFromU8, type Unzipped, unzipSync } from "fflate";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import {
	type Manifest,
	manifestSchema,
} from "../../src/adapters/words/wordspack-schema";
import { createWordspackSink } from "../../src/adapters/words/wordspack-writer";
import type { WordRow } from "../../src/core/collection";
import type { ExportClip, ExportPack } from "../../src/core/export";
import type { VideoMeta } from "../../src/core/video";

// Эталон — пакет, который записал сам Words (DECISIONS п. 155): в нём всё, что пишет расширение.
interface Raw {
	[key: string]: unknown;
	decks: Record<string, unknown>[];
	entries: Record<string, unknown>[];
}

const etalonBytes = new Uint8Array(
	readFileSync(resolve("tests/fixtures/words-etalon.wordspack")),
);
const etalonFiles = unzipSync(etalonBytes);

function text(files: Unzipped, name: string): string {
	const file = files[name];
	if (!file) throw new Error(`в zip нет ${name}`);
	return strFromU8(file);
}

const etalon = JSON.parse(text(etalonFiles, "words.json")) as Raw;

/** Клип первой записи эталона, у которой он есть: его портят в тестах схемы. */
function rawClip(raw: Raw): Record<string, unknown> {
	const found = raw.entries.find((e) => e.audio)?.audio;
	if (!found) throw new Error("в эталоне нет клипа audio");
	return found as Record<string, unknown>;
}

const NOW = Date.UTC(2026, 10, 2, 10, 0, 0, 123);
const AT = "2026-11-02T10:00:00Z";

/** Свежие зависимости: время стоит, UUID идут по порядку и проходят `v.uuid()`. */
function deps() {
	let n = 0;
	return {
		version: "0.0.0",
		now: () => NOW,
		newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
	};
}

const SHOW: VideoMeta = {
	platform: "netflix",
	videoId: "1",
	title: "The One",
	show: "Friends",
	season: 2,
	episode: 5,
	durationMs: 0,
};

const word = (over: Partial<WordRow> = {}): WordRow => ({
	id: "w1",
	videoKey: "netflix:1",
	cueId: "1",
	startMs: 754_000,
	endMs: 756_000,
	term: "run",
	lemmas: ["run"],
	meaning: "бежать",
	generalMeanings: ["бежать", "управлять"],
	ipa: "/ɹʌn/",
	example: "He ran away.",
	exampleTranslation: "Он убежал.",
	audioKey: "a1",
	learning: "en",
	createdAt: NOW - 1000,
	...over,
});

const clip = (over: Partial<ExportClip> = {}): ExportClip => ({
	bytes: new Uint8Array([1, 2, 3, 4]),
	ext: "m4a",
	seconds: 1.7,
	...over,
});

const FULL: ExportPack = {
	video: SHOW,
	words: [
		word(),
		word({ id: "w2", startMs: 800_000, term: "pull off", audioKey: undefined }),
	],
	phrases: [
		{
			text: "Could you run that by me again?",
			startMs: 900_000,
			firstAt: NOW - 5000,
			audioKey: "p1",
			translation: "Можешь повторить?",
		},
		{
			text: "What did he just say?",
			startMs: 910_000,
			firstAt: NOW - 4000,
			translation: "",
		},
	],
	clips: new Map([
		["a1", clip()],
		["p1", clip({ seconds: undefined })],
	]),
};

function written(pack: ExportPack = FULL) {
	const file = createWordspackSink(deps()).write(pack);
	const files = unzipSync(file.bytes);
	const manifest = JSON.parse(text(files, "words.json")) as Manifest;
	return { file, files, manifest };
}

const entryOf = (manifest: Manifest, term: string) => {
	const entry = manifest.entries.find((e) => e.term === term);
	if (!entry) throw new Error(`нет записи ${term}`);
	return entry;
};

const mediaOf = (files: Unzipped) =>
	Object.keys(files).filter((name) => name.startsWith("Media/"));

const ISO_SECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

describe("эталон Words и схема (критерий 1)", () => {
	it("эталон проходит manifestSchema и покрывает всё нужное", () => {
		expect(v.safeParse(manifestSchema, etalon).success).toBe(true);
		const has = (key: string) => etalon.entries.some((e) => key in e);
		for (const key of ["kind", "source", "audio", "exampleAudio"])
			expect(has(key), key).toBe(true);
		expect(etalon.decks.some((d) => "parentID" in d)).toBe(true);
	});

	it("схема отвергает эталон без createdAt у колоды", () => {
		const broken = structuredClone(etalon);
		delete broken.decks[0]?.createdAt;
		expect(v.safeParse(manifestSchema, broken).success).toBe(false);
	});

	it("схема отвергает эталон без addedAt у клипа", () => {
		const broken = structuredClone(etalon);
		delete rawClip(broken).addedAt;
		expect(v.safeParse(manifestSchema, broken).success).toBe(false);
	});

	it("схема отвергает дату с миллисекундами", () => {
		const broken = structuredClone(etalon);
		broken.createdAt = "2026-11-02T10:00:00.123Z";
		expect(v.safeParse(manifestSchema, broken).success).toBe(false);
	});

	it("схема отвергает источник клипа tts и файл вне Media/", () => {
		for (const patch of [{ source: "tts" }, { file: "Other/x.m4a" }]) {
			const broken = structuredClone(etalon);
			Object.assign(rawClip(broken), patch);
			expect(v.safeParse(manifestSchema, broken).success).toBe(false);
		}
	});

	it("незнакомый kind и любой адрес источника схему проходят", () => {
		const loose = structuredClone(etalon);
		const first = loose.entries[0];
		if (first)
			Object.assign(first, {
				kind: "future",
				source: { label: "x", url: "javascript:alert(1)" },
			});
		expect(v.safeParse(manifestSchema, loose).success).toBe(true);
	});

	it("пакет расширения проходит схему", () => {
		const { manifest } = written();
		expect(v.safeParse(manifestSchema, manifest).success).toBe(true);
	});
});

describe("структура пакета совпадает с эталоном", () => {
	it("имена в zip: words.json, README.txt, потом Media/…", () => {
		const names = Object.keys(written().files);
		expect(names.slice(0, 2)).toEqual(["words.json", "README.txt"]);
		expect(names.slice(2).every((n) => n.startsWith("Media/"))).toBe(true);
		expect(Object.keys(etalonFiles).slice(0, 2)).toEqual(names.slice(0, 2));
	});

	it("верхний уровень: те же ключи, формат 1, без прогресса, createdBy", () => {
		const { manifest } = written();
		expect(Object.keys(manifest).sort()).toEqual(Object.keys(etalon).sort());
		expect(manifest.format).toBe(1);
		expect(manifest.includesProgress).toBe(false);
		expect(manifest.reviews).toEqual([]);
		expect(manifest.createdBy).toBe("Words EX 0.0.0");
	});

	it("ключи Entry и source — из эталонных, типы те же, обязательные на месте", () => {
		const known = new Map<string, unknown>();
		const knownSource = new Map<string, unknown>();
		for (const entry of etalon.entries) {
			for (const [k, val] of Object.entries(entry))
				if (!known.has(k)) known.set(k, val);
			for (const [k, val] of Object.entries(entry.source ?? {}))
				if (!knownSource.has(k)) knownSource.set(k, val);
		}
		const required = [
			"id",
			"profileID",
			"deckID",
			"term",
			"meaning",
			"createdAt",
			"updatedAt",
		];
		for (const entry of written().manifest.entries) {
			for (const [k, val] of Object.entries(entry))
				expect(typeof val, k).toBe(typeof known.get(k));
			for (const key of required) expect(key in entry, key).toBe(true);
			for (const [k, val] of Object.entries(entry.source ?? {}))
				expect(typeof val, k).toBe(typeof knownSource.get(k));
		}
	});

	it("ключи Deck и AudioClip — из эталонных, обязательные на месте", () => {
		const deckKeys = new Set(etalon.decks.flatMap((d) => Object.keys(d)));
		const clips = etalon.entries.flatMap((e) =>
			[e.audio, e.exampleAudio].filter(Boolean),
		) as Record<string, unknown>[];
		const clipKeys = new Set(clips.flatMap((c) => Object.keys(c)));
		const { manifest } = written();
		for (const deck of manifest.decks) {
			for (const k of Object.keys(deck)) expect(deckKeys.has(k), k).toBe(true);
			for (const k of ["id", "profileID", "name", "createdAt"])
				expect(k in deck, k).toBe(true);
		}
		for (const entry of manifest.entries)
			for (const c of [entry.audio, entry.exampleAudio]) {
				if (!c) continue;
				for (const k of Object.keys(c)) expect(clipKeys.has(k), k).toBe(true);
				for (const k of ["id", "file", "source", "addedAt"])
					expect(k in c, k).toBe(true);
			}
	});

	it("ссылки сходятся: колоды, профиль, файлы в обе стороны", () => {
		const { manifest, files } = written();
		const profile = manifest.profiles[0]?.id;
		const deckIds = new Set(manifest.decks.map((d) => d.id));
		for (const deck of manifest.decks) {
			expect(deck.profileID).toBe(profile);
			if (deck.parentID) expect(deckIds.has(deck.parentID)).toBe(true);
		}
		const used = new Set<string>();
		for (const entry of manifest.entries) {
			expect(entry.profileID).toBe(profile);
			expect(deckIds.has(entry.deckID ?? "")).toBe(true);
			for (const c of [entry.audio, entry.exampleAudio])
				if (c) used.add(c.file);
		}
		for (const file of used) expect(file in files, file).toBe(true);
		expect(new Set(mediaOf(files))).toEqual(used);
	});

	it("сжатие: текст deflate, клипы store, байты клипа целы", () => {
		const seen: { name: string; compression: number }[] = [];
		const { file } = written();
		const files = unzipSync(file.bytes, {
			filter: (f) => {
				seen.push({ name: f.name, compression: f.compression });
				return true;
			},
		});
		for (const { name, compression } of seen)
			expect(compression, name).toBe(name.startsWith("Media/") ? 0 : 8);
		for (const name of mediaOf(files))
			expect(Array.from(files[name] ?? [])).toEqual([1, 2, 3, 4]);
	});

	it("без zip64: запись конца каталога в последних 22 байтах", () => {
		const { bytes } = written().file;
		const sig = (i: number) => Array.from(bytes.subarray(i, i + 4));
		expect(sig(bytes.length - 22)).toEqual([0x50, 0x4b, 0x05, 0x06]);
		expect(sig(bytes.length - 42)).not.toEqual([0x50, 0x4b, 0x06, 0x07]);
	});

	it("путь клипа — Media/<uuid>.<расширение клипа>", () => {
		const pack: ExportPack = {
			...FULL,
			clips: new Map([
				["a1", clip()],
				["p1", clip({ ext: "wav" })],
			]),
		};
		const files = mediaOf(written(pack).files);
		expect(files).toHaveLength(2);
		expect(
			files.filter((n) => /^Media\/[0-9a-f-]{36}\.m4a$/.test(n)),
		).toHaveLength(1);
		expect(
			files.filter((n) => /^Media\/[0-9a-f-]{36}\.wav$/.test(n)),
		).toHaveLength(1);
	});
});

// Я7a: профиль пакета — пара слов, имя — изучаемый язык по-английски.
describe("профиль по паре (Я7a)", () => {
	it("en → ru — прежний «English»", () => {
		expect(written().manifest.profiles).toMatchObject([
			{ name: "English", learningCode: "en", nativeCode: "ru" },
		]);
	});

	it("de → ru — «German», de → en и es → de — свои коды", () => {
		const profile = (
			learningCode: "de" | "es",
			nativeCode: "ru" | "en" | "de",
		) => written({ ...FULL, learningCode, nativeCode }).manifest.profiles;
		expect(profile("de", "ru")).toMatchObject([
			{ name: "German", learningCode: "de", nativeCode: "ru" },
		]);
		expect(profile("de", "en")).toMatchObject([
			{ name: "German", learningCode: "de", nativeCode: "en" },
		]);
		expect(profile("es", "de")).toMatchObject([
			{ name: "Spanish", learningCode: "es", nativeCode: "de" },
		]);
	});
});

describe("поля и колоды (F9)", () => {
	it("слово: поля по таблице", () => {
		const { manifest } = written();
		const entry = entryOf(manifest, "run");
		const wordsDeck = manifest.decks.find((d) => d.name === "S02E05");
		expect(entry.deckID).toBe(wordsDeck?.id);
		expect(entry).toMatchObject({
			meaning: "бежать",
			transcription: "/ɹʌn/",
			example: "He ran away.",
			exampleTranslation: "Он убежал.",
			note: "бежать, управлять",
			// Слово сохранено секундой раньше, миллисекунды отброшены.
			createdAt: "2026-11-02T09:59:59Z",
			updatedAt: "2026-11-02T09:59:59Z",
		});
		expect(entry.source).toEqual({ label: "Friends S02E05 · 12:34" });
		expect(entry.exampleAudio).toMatchObject({
			source: "imported",
			addedAt: AT,
			seconds: 1.7,
		});
		expect(entry.exampleAudio?.file).toMatch(/^Media\/[0-9a-f-]{36}\.m4a$/);
		for (const key of ["audio", "kind", "cards"])
			expect(key in entry).toBe(false);
	});

	it("фраза-карточка: перевод в meaning, клип в audio, kind phrase", () => {
		const entry = entryOf(
			written().manifest,
			"Could you run that by me again?",
		);
		expect(entry).toMatchObject({
			meaning: "Можешь повторить?",
			example: "",
			exampleTranslation: "",
			transcription: "",
			note: "",
			kind: "phrase",
		});
		expect(entry.source).toEqual({ label: "Friends S02E05 · 15:00" });
		expect(entry.audio?.source).toBe("imported");
		expect("exampleAudio" in entry).toBe(false);
		const bare = entryOf(written().manifest, "What did he just say?");
		expect(bare.meaning).toBe("");
		expect("audio" in bare).toBe(false);
	});

	it("серия: три колоды, у родителя нет ключа parentID", () => {
		const { decks } = written().manifest;
		expect(decks.map((d) => d.name)).toEqual([
			"Friends",
			"S02E05",
			"S02E05 · на слух",
		]);
		const [parent, ...children] = decks;
		expect(parent && "parentID" in parent).toBe(false);
		for (const child of children) expect(child.parentID).toBe(parent?.id);
	});

	it("только слова — без колоды на слух, только фразы — без колоды слов", () => {
		const onlyWords = written({ ...FULL, phrases: [] }).manifest.decks;
		expect(onlyWords.map((d) => d.name)).toEqual(["Friends", "S02E05"]);
		const onlyPhrases = written({ ...FULL, words: [] }).manifest.decks;
		expect(onlyPhrases.map((d) => d.name)).toEqual([
			"Friends",
			"S02E05 · на слух",
		]);
	});

	it("фильм — две верхние колоды, YouTube — Канал › Название", () => {
		const movie: VideoMeta = {
			platform: "netflix",
			videoId: "2",
			title: "Heat",
			durationMs: 0,
		};
		const decks = written({ ...FULL, video: movie }).manifest.decks;
		expect(decks.map((d) => d.name)).toEqual(["Heat", "Heat · на слух"]);
		expect(decks.some((d) => "parentID" in d)).toBe(false);

		const tube: VideoMeta = {
			platform: "youtube",
			videoId: "abc",
			title: "Trees",
			channel: "Veritasium",
			durationMs: 0,
		};
		const names = written({ ...FULL, video: tube }).manifest.decks.map(
			(d) => d.name,
		);
		expect(names).toEqual(["Veritasium", "Trees", "Trees · на слух"]);
	});

	it("длинное название: колода на слух не длиннее 60 и кончается суффиксом", () => {
		const long: VideoMeta = {
			platform: "youtube",
			videoId: "abc",
			title: "A".repeat(80),
			channel: "C",
			durationMs: 0,
		};
		const decks = written({ ...FULL, video: long }).manifest.decks;
		const hear = decks.at(-1)?.name ?? "";
		expect(hear.length).toBeLessThanOrEqual(60);
		expect(hear.endsWith(" · на слух")).toBe(true);
	});

	it("все даты — в секундах, даже когда время с миллисекундами", () => {
		const { manifest, files } = written();
		expect(manifest.createdAt).toBe(AT);
		expect(text(files, "words.json")).not.toMatch(/\d\.\d{3}Z/);
		for (const d of manifest.decks) expect(d.createdAt).toMatch(ISO_SECONDS);
		for (const e of manifest.entries) {
			expect(e.createdAt).toMatch(ISO_SECONDS);
			expect(e.updatedAt).toMatch(ISO_SECONDS);
		}
	});

	it("audioKey без клипа: запись есть, звука нет, в Media пусто", () => {
		const pack: ExportPack = { ...FULL, clips: new Map() };
		const { manifest, files } = written(pack);
		expect(manifest.entries).toHaveLength(4);
		expect(manifest.entries.some((e) => e.audio || e.exampleAudio)).toBe(false);
		expect(mediaOf(files)).toEqual([]);
	});

	it("общий audioKey: один файл, разные id клипов", () => {
		const pack: ExportPack = {
			...FULL,
			words: [word(), word({ id: "w2", startMs: 800_000, term: "pull off" })],
			phrases: [],
		};
		const { manifest, files } = written(pack);
		const [a, b] = manifest.entries.map((e) => e.exampleAudio);
		expect(mediaOf(files)).toHaveLength(1);
		expect(a?.file).toBe(b?.file);
		expect(a?.id).not.toBe(b?.id);
	});

	it("многострочная реплика уходит в одну строку", () => {
		const pack: ExportPack = {
			...FULL,
			words: [word({ term: "give\nup", example: "He\n gave   up." })],
			phrases: [
				{ text: "Wait,\nwhat?", startMs: 1, firstAt: NOW, translation: "" },
			],
		};
		const { manifest } = written(pack);
		expect(entryOf(manifest, "give up").example).toBe("He gave up.");
		expect(entryOf(manifest, "Wait, what?").kind).toBe("phrase");
	});

	it("note слова: значения без источника; пусто, если значений нет", () => {
		const some = entryOf(written().manifest, "run");
		expect(some.note).not.toContain("Friends");
		const pack: ExportPack = {
			...FULL,
			words: [word({ generalMeanings: [] })],
			phrases: [],
		};
		expect(entryOf(written(pack).manifest, "run").note).toBe("");
	});

	it("источник: серия, без сезона, фильм, часы, YouTube", () => {
		const label = (video: VideoMeta, ms = 754_000) => {
			const pack: ExportPack = {
				...FULL,
				video,
				words: [word({ startMs: ms })],
				phrases: [],
			};
			return entryOf(written(pack).manifest, "run").source;
		};
		const base = { videoId: "abc", durationMs: 0 } as const;
		expect(label({ ...SHOW, season: undefined })).toEqual({
			label: "Friends E05 · 12:34",
		});
		expect(
			label({ ...base, platform: "netflix", title: "Heat" }, 3_723_000),
		).toEqual({
			label: "Heat · 1:02:03",
		});
		const longShow = "Q".repeat(80);
		expect(label({ ...SHOW, show: longShow })?.label).toBe(
			`${longShow} S02E05 · 12:34`,
		);
		const tube = { ...base, platform: "youtube", title: "Trees" } as const;
		expect(label({ ...tube, channel: "Veritasium" })).toEqual({
			label: "Veritasium · 12:34",
			url: "https://www.youtube.com/watch?v=abc&t=754s",
		});
		expect(label(tube)?.label).toBe("Trees · 12:34");
		expect(label(SHOW) && "url" in (label(SHOW) ?? {})).toBe(false);
	});

	it("любой сайт (Л6): подпись как у Netflix, ссылка на страницу, тайм-код со сдвигом", () => {
		const web: VideoMeta = {
			platform: "web",
			videoId: "h1",
			title: "",
			show: "Декстер",
			season: 1,
			episode: 1,
			pageUrl: "https://site.test/episode/l3",
			offsetMs: 1000,
			durationMs: 0,
		};
		const pack = (video: VideoMeta): ExportPack => ({
			...FULL,
			video,
			words: [word({ startMs: 4000 })],
			phrases: [],
		});
		const { manifest } = written(pack(web));
		expect(entryOf(manifest, "run").source).toEqual({
			label: "Декстер S01E01 · 0:05",
			url: "https://site.test/episode/l3",
		});
		const parent = manifest.decks.find((d) => d.name === "Декстер");
		expect(manifest.decks.find((d) => d.name === "S01E01")?.parentID).toBe(
			parent?.id,
		);
		const movie = written(
			pack({
				...web,
				title: "Мачо и ботан",
				show: undefined,
				season: undefined,
				episode: undefined,
				offsetMs: undefined,
			}),
		).manifest;
		expect(entryOf(movie, "run").source).toEqual({
			label: "Мачо и ботан · 0:04",
			url: "https://site.test/episode/l3",
		});
		expect(movie.decks.map((d) => d.name)).toEqual(["Мачо и ботан"]);
	});

	it("пустой пакет — исключение", () => {
		expect(() => written({ ...FULL, words: [], phrases: [] })).toThrow(
			"Нечего экспортировать",
		);
	});

	it("имя файла: серия, запрещённые символы, точка в конце, пусто", () => {
		const named = (title: string) =>
			written({
				...FULL,
				video: { platform: "netflix", videoId: "2", title, durationMs: 0 },
			}).file.name;
		expect(written().file.name).toBe("Friends S02E05.wordspack");
		expect(named('AC/DC: "Live"?')).toBe("AC DC Live.wordspack");
		expect(named("Hello...")).toBe("Hello.wordspack");
		expect(named("///")).toBe("Words EX.wordspack");
		expect(named("...And Justice")).toBe("And Justice.wordspack");
		// Склейка эмодзи (ZWJ) и метки направления Chrome не принимает в имени файла.
		const family = named("👨\u200d👩\u200d👧 Family\u200e");
		expect(family).not.toMatch(/[\u200d\u200e]/u);
		expect(family).toBe("👨 👩 👧 Family.wordspack");
	});

	it("README: числа и подсказка про Add Words", () => {
		const readme = text(written().files, "README.txt");
		expect(readme).toContain("В нём 2 слов, 2 фраз и 2 аудиофайлов.");
		expect(readme).toContain("Серия: Friends › S02E05.");
		expect(readme).toContain("Add Words");
		// Предупреждение о дублях (этап 20).
		expect(readme).toContain("во всём профиле");
		expect(readme).toContain("останется в своей колоде");
		expect(readme).toContain("только пустое");
	});

	it("одинаковые зависимости — одинаковые байты", () => {
		const a = createWordspackSink(deps()).write(FULL).bytes;
		const b = createWordspackSink(deps()).write(FULL).bytes;
		expect(Buffer.compare(a, b)).toBe(0);
	});
});
