import "fake-indexeddb/auto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { unzipSync } from "fflate";
import { expect, it } from "vitest";
import { createWordspackSink } from "../../src/adapters/words/wordspack-writer";
import type { WordRow } from "../../src/core/collection";
import {
	type ExportClip,
	type ExportPack,
	type ExportStore,
	exportEpisode,
} from "../../src/core/export";
import type { VideoMeta } from "../../src/core/video";
import { collectExport, markExported, openVideo } from "../../src/db/library";
import { openDb } from "../../src/db/schema";
import { seedClips, seedSeries, wordRow } from "./series-data";

// Образцы для ручной проверки в Words (ROADMAP, этап 19): `npm run wordspack:sample` пишет четыре
// пакета в `.output/wordspack/`, `npm run wordspack:probe` читает их кодом Words. Обычный
// `npm test` образцов не пишет. Слова редкие нарочно: слово, которое уже есть в профиле, Words
// не создаст заново.

const NOW = Date.UTC(2026, 10, 2, 12, 0, 0);

const etalon = unzipSync(
	new Uint8Array(
		readFileSync(resolve("tests/fixtures/words-etalon.wordspack")),
	),
);
const m4a = Object.entries(etalon).find(([name]) => name.endsWith(".m4a"))?.[1];

function clip(): ExportClip {
	if (!m4a) throw new Error("в эталоне нет .m4a");
	return { bytes: m4a, ext: "m4a", seconds: 1.76 };
}

const word = (over: Partial<WordRow>): WordRow => ({
	id: crypto.randomUUID(),
	videoKey: "v",
	cueId: "1",
	startMs: 754_000,
	endMs: 757_000,
	term: "",
	lemmas: [],
	meaning: "",
	generalMeanings: [],
	example: "",
	learning: "en",
	createdAt: NOW,
	...over,
});

const phrase = (
	text: string,
	startMs: number,
	translation: string,
	audioKey?: string,
) => ({
	text,
	startMs,
	firstAt: NOW,
	translation,
	...(audioKey && { audioKey }),
});

const clips = new Map([
	["w", clip()],
	["p", clip()],
]);

const friends: VideoMeta = {
	platform: "netflix",
	videoId: "1",
	title: "The One",
	show: "Friends",
	season: 2,
	episode: 5,
	durationMs: 0,
};
const heat: VideoMeta = {
	platform: "netflix",
	videoId: "2",
	title: "Heat",
	durationMs: 0,
};
const trees: VideoMeta = {
	platform: "youtube",
	videoId: "abc123",
	title: "How Trees Bend the Laws of Physics",
	channel: "Veritasium",
	durationMs: 0,
};

const packs: ExportPack[] = [
	{
		video: friends,
		words: [
			word({
				term: "curmudgeonly",
				meaning: "ворчливый",
				ipa: "/kɜːˈmʌdʒənli/",
				generalMeanings: ["ворчливый", "сварливый"],
				example: "He is a curmudgeonly old man.",
				exampleTranslation: "Он ворчливый старик.",
				audioKey: "w",
			}),
			word({
				term: "bamboozle",
				meaning: "одурачить",
				startMs: 800_000,
				example: "Don't let him bamboozle you.",
				exampleTranslation: "Не дай ему тебя одурачить.",
			}),
		],
		phrases: [
			phrase(
				"Could you run that by me again?",
				900_000,
				"Можешь повторить ещё раз?",
				"p",
			),
			phrase("What did he just say?", 910_000, ""),
		],
		clips,
	},
	{
		video: heat,
		words: [
			word({
				term: "lackadaisical",
				meaning: "вялый",
				example: "A lackadaisical attitude.",
				exampleTranslation: "Вялое отношение.",
			}),
		],
		phrases: [
			phrase(
				"I need you to listen.",
				3_723_000,
				"Мне нужно, чтобы ты послушал.",
			),
		],
		clips: new Map(),
	},
	{
		video: trees,
		words: [
			word({
				term: "perspicacious",
				meaning: "проницательный",
				example: "A perspicacious observer.",
				exampleTranslation: "Проницательный наблюдатель.",
				audioKey: "w",
			}),
		],
		phrases: [
			phrase("That is the whole trick.", 120_000, "В этом весь фокус.", "p"),
		],
		clips,
	},
	// Я7a: немецкий ролик — пакет пары de → ru, Words создаёт профиль German.
	{
		video: {
			platform: "youtube",
			videoId: "de-sample",
			title: "Ein Tag in Berlin",
			channel: "Deutsch mit Anna",
			durationMs: 0,
		},
		words: [
			word({
				term: "Zeile",
				meaning: "строка",
				ipa: "/ˈt͡saɪ̯lə/",
				generalMeanings: ["строка", "ряд"],
				example: "Lies die nächste Zeile.",
				exampleTranslation: "Прочитай следующую строку.",
				learning: "de",
				audioKey: "w",
			}),
		],
		phrases: [phrase("Wie geht's dir heute?", 60_000, "Как ты сегодня?", "p")],
		clips,
		learningCode: "de",
		nativeCode: "ru",
	},
	// Я9b: японский ролик — пара ja → ru, профиль Japanese; транскрипция — чтение каной.
	{
		video: {
			platform: "youtube",
			videoId: "ja-sample",
			title: "東京の一日",
			channel: "日本語チャンネル",
			durationMs: 0,
		},
		words: [
			word({
				term: "飲む",
				meaning: "пить",
				ipa: "のむ",
				generalMeanings: ["пить", "выпить"],
				example: "コーヒーを飲みました。",
				exampleTranslation: "Я выпил кофе.",
				learning: "ja",
				audioKey: "w",
			}),
		],
		phrases: [
			phrase("今日はいい天気ですね。", 60_000, "Сегодня хорошая погода.", "p"),
		],
		clips,
		learningCode: "ja",
		nativeCode: "ru",
	},
];

it.runIf(process.env.WORDSPACK_SAMPLE)("пишет образцы пакетов", () => {
	const dir = resolve(".output/wordspack");
	mkdirSync(dir, { recursive: true });
	const sink = createWordspackSink({ version: "0.0.0" });
	for (const pack of packs) {
		const file = sink.write(pack);
		writeFileSync(resolve(dir, file.name), file.bytes);
	}
	expect(packs).toHaveLength(5);
});

// Серия из БД, как её собирает кнопка в панели (этап 20): 10 слов и 5 фраз, потом новое слово и
// фраза вторым пакетом. Words должен принять оба и не задвоить колоды.
it.runIf(process.env.WORDSPACK_SAMPLE)(
	"пишет образцы экспорта серии",
	async () => {
		const dir = resolve(".output/wordspack");
		mkdirSync(dir, { recursive: true });
		const db = openDb("sample-series");
		try {
			const severance: VideoMeta = {
				platform: "netflix",
				videoId: "777",
				title: "The Pilot",
				show: "Severance",
				season: 1,
				episode: 3,
				durationMs: 0,
			};
			const key = "netflix:777";
			await openVideo(db, severance);
			await seedSeries(db, key, `${key}:en.human`);
			// Клип из эталона на каждую реплику: `wordspack:probe` проверяет, что звук играет.
			await seedClips(db, key, () => clip().bytes);
			const store: ExportStore = {
				exportDraft: (k, all) => collectExport(db, k, all),
				markExported: (words, peeks) => markExported(db, words, peeks),
			};
			const sink = createWordspackSink({ version: "0.0.0" });
			const save = (name: string) => async (file: { bytes: Uint8Array }) =>
				writeFileSync(resolve(dir, name), file.bytes);
			await exportEpisode(
				{ store, sink, save: save("Severance S01E03.wordspack") },
				key,
				false,
			);
			await db.words.add(
				wordRow({
					id: "late",
					videoKey: key,
					cueId: "late",
					startMs: 500_000,
					endMs: 502_000,
					term: "perspicacious",
					meaning: "проницательный",
					example: "A perspicacious remark.",
					exampleTranslation: "Проницательное замечание.",
					createdAt: Date.now(),
				}),
			);
			await db.peeks.add({
				key: `${key}:late-p`,
				videoKey: key,
				cueId: "late-p",
				trackKey: `${key}:en.human`,
				text: "One more phrase.",
				startMs: 600_000,
				endMs: 602_000,
				count: 1,
				firstAt: 1,
				lastAt: 1,
				selected: true,
			});
			await exportEpisode(
				{ store, sink, save: save("Severance S01E03 (новые).wordspack") },
				key,
				false,
			);
		} finally {
			await db.delete();
		}
	},
);
