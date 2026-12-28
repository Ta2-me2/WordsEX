import { describe, expect, it } from "vitest";
import { parseAsrJson3 } from "../../src/adapters/platforms/youtube/json3";
import {
	type AsrWord,
	llmPhrases,
	phrasesOf,
	segmentWords,
	wordRange,
} from "../../src/core/asr";
import { cleanCues } from "../../src/core/clean";
import { tokenize } from "../../src/core/cues";
import {
	CLOCK_SLACK_MS,
	CLOCK_START,
	CLOCK_WAIT_MS,
	clockFrame,
	clockSeek,
	guessTimes,
	spokenCount,
	tokenTimes,
} from "../../src/core/highlight";
import { parseAsrBatch } from "../../src/core/llm/parse";
import answer from "../fixtures/asr-llm-answer.json";
import asr from "../fixtures/json3-asr.json";

// Поток как у двойника e2asr: слово через 300 мс, фраза k — с 1000 + 3000k мс.
const TEXT = "so we went down there and then nobody came back";
const words: AsrWord[] = TEXT.split(" ").map((text, i) => {
	const startMs = 1000 + 3000 * Math.floor(i / 5) + 300 * (i % 5);
	return { text, startMs, endMs: startMs + 300 };
});
const cue = (id: string, text: string) => ({
	id,
	startMs: 0,
	endMs: 0,
	text,
});

describe("guessTimes: точных времён нет, слова светлеют на глаз", () => {
	const at = (text: string, startMs: number, endMs: number) =>
		guessTimes({ id: "x", text, startMs, endMs });

	it("первое слово — сразу, остальные — по месту в строке, последнее — до конца фразы", () => {
		const times = at("one two three four", 1000, 3000);
		expect(times.map(Math.round)).toEqual([1000, 1360, 1720, 2260]);
		expect(spokenCount(times, 999)).toBe(0);
		expect(spokenCount(times, 1000)).toBe(1);
		expect(spokenCount(times, 2300)).toBe(4);
	});

	it("короткая реплика висит долго — говорят её всё равно быстро", () => {
		expect(at("Come on", 0, 7000).map(Math.round)).toEqual([0, 450]);
	});

	it("две строки диалога — подряд; пустой текст — ничего", () => {
		const times = at("Hey.\nWhat now?", 0, 1500);
		expect(times).toHaveLength(3);
		expect([...times].sort((a, b) => a - b)).toEqual(times);
		expect(at("", 0, 1000)).toEqual([]);
	});
});

describe("tokenTimes", () => {
	it("эвристическая фраза: время токена — начало его слова", () => {
		expect(tokenTimes(cue("5-9", "and then nobody came back"), words)).toEqual([
			4000, 4300, 4600, 4900, 5200,
		]);
	});

	it("фраза LLM: пунктуация и регистр не мешают, склейка двух фраз", () => {
		expect(
			tokenTimes(
				cue("0-9", "So we went down there, and then nobody came back."),
				words,
			),
		).toEqual([1000, 1300, 1600, 1900, 2200, 4000, 4300, 4600, 4900, 5200]);
	});

	it("токена нет в потоке — время соседа слева, в начале — справа", () => {
		// Модель вставила слово, которого не говорили.
		expect(
			tokenTimes(cue("5-9", "and then really nobody came back"), words),
		).toEqual([4000, 4300, 4300, 4600, 4900, 5200]);
		expect(
			tokenTimes(cue("5-9", "Well, and then nobody came back"), words),
		).toEqual([4000, 4000, 4300, 4600, 4900, 5200]);
		// Модель склеила два слова потока в одно.
		expect(tokenTimes(cue("0-4", "so we went downthere"), words)).toEqual([
			1000, 1300, 1600, 1600,
		]);
	});

	it("слово потока пропало из строки — остальные со своим временем", () => {
		expect(tokenTimes(cue("5-9", "and then came back"), words)).toEqual([
			4000, 4300, 4900, 5200,
		]);
	});

	it("субтитры от людей и строка без общих слов — без подсветки", () => {
		expect(tokenTimes(cue("3", "and then nobody came back"), words)).toBeNull();
		expect(tokenTimes(cue("5-9", "совсем другое"), words)).toBeNull();
	});

	it("настоящие автосубтитры 6xQ8LQfkBg4 с нарезкой LLM: время каждого токена в своей фразе", () => {
		const stream = parseAsrJson3(asr);
		const heuristic = cleanCues(segmentWords(stream));
		// Ответ модели — на первые 46 слов.
		const batch = heuristic.filter(
			(cue) => (wordRange(cue.id)?.[1] ?? 0) <= 45,
		);
		const out = parseAsrBatch(JSON.stringify(answer), batch);
		if (!out.ok) throw new Error(out.reason);
		const phrases = cleanCues(
			phrasesOf(
				heuristic,
				stream,
				llmPhrases(out.value.map((t) => [t.id, t] as const)),
			),
		);
		for (const phrase of phrases) {
			const times = tokenTimes(phrase, stream);
			expect(times, phrase.id).toHaveLength(tokenize(phrase.text).length);
			if (!times) continue;
			expect(times[0]).toBe(phrase.startMs);
			for (let i = 1; i < times.length; i++)
				expect(times[i]).toBeGreaterThanOrEqual(times[i - 1] ?? 0);
			expect(times.at(-1)).toBeLessThan(phrase.endMs);
		}
	});
});

describe("spokenCount", () => {
	const times = [4000, 4300, 4300, 4600];
	it.each([
		[3999, 0],
		[4000, 1],
		[4299, 1],
		[4300, 3],
		[4450, 3],
		[4600, 4],
		[9000, 4],
	])("в %i мс сказано %i", (ms, n) => {
		expect(spokenCount(times, ms)).toBe(n);
	});
});

describe("часы подсветки", () => {
	it("кадры идут — время кадра", () => {
		expect(clockFrame(CLOCK_START, 4450, 0).ms).toBe(4450);
	});

	it("своя перемотка: сразу на цели, кадры старой позиции пропускаются", () => {
		let clock = clockSeek(4000, 100);
		expect(clock.ms).toBe(4000);
		clock = clockFrame(clock, 9000, 120);
		expect(clock.ms).toBe(4000);
		clock = clockFrame(clock, 4000 + CLOCK_SLACK_MS, 140);
		expect(clock).toEqual({ ms: 4000 + CLOCK_SLACK_MS, seek: null });
		// Дошли — дальше любые кадры, и назад тоже.
		expect(clockFrame(clock, 1000, 160).ms).toBe(1000);
	});

	it("кадры до цели не дошли — после ожидания верим кадрам", () => {
		const clock = clockSeek(4000, 100);
		expect(clockFrame(clock, 9000, 100 + CLOCK_WAIT_MS - 1).ms).toBe(4000);
		expect(clockFrame(clock, 9000, 100 + CLOCK_WAIT_MS).ms).toBe(9000);
	});
});
