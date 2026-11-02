import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { unzipSync } from "fflate";
import { expect, it } from "vitest";
import { createWordspackSink } from "../../src/adapters/words/wordspack-writer";
import type { WordRow } from "../../src/core/collection";
import type { ExportClip, ExportPack } from "../../src/core/export";
import type { VideoMeta } from "../../src/core/video";

// Образцы для ручной проверки в Words (ROADMAP, этап 19): `npm run wordspack:sample` пишет три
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
];

it.runIf(process.env.WORDSPACK_SAMPLE)("пишет образцы пакетов", () => {
	const dir = resolve(".output/wordspack");
	mkdirSync(dir, { recursive: true });
	const sink = createWordspackSink({ version: "0.0.0" });
	for (const pack of packs) {
		const file = sink.write(pack);
		writeFileSync(resolve(dir, file.name), file.bytes);
	}
	expect(packs).toHaveLength(3);
});
