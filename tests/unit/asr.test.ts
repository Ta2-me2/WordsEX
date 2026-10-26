import { describe, expect, it } from "vitest";
import { parseAsrJson3 } from "../../src/adapters/platforms/youtube/json3";
import {
	type AsrWord,
	asrCueId,
	MAX_WORDS,
	PAUSE_MS,
	segmentWords,
	WORD_MS,
	wordCount,
	wordRange,
} from "../../src/core/asr";
import { cleanCues } from "../../src/core/clean";
import { tokenize } from "../../src/core/cues";
import asr from "../fixtures/json3-asr.json";

// Настоящие автосубтитры YouTube `6xQ8LQfkBg4` (7:41, вариант с пунктуацией), этап 11a.
const words = parseAsrJson3(asr);
const cues = segmentWords(words);

// Поток без пунктуации: слова через `step` мс, `long` — шаг перед словом с этим номером.
function stream(n: number, step = 300, long: Record<number, number> = {}) {
	const out: AsrWord[] = [];
	let at = 0;
	for (let i = 0; i < n; i++) {
		at += i ? (long[i] ?? step) : 0;
		out.push({ text: `w${i}`, startMs: at, endMs: at + step });
	}
	return out;
}
const ranges = (list: AsrWord[]) =>
	segmentWords(list).map((cue) => wordRange(cue.id));

describe("parseAsrJson3 на настоящих автосубтитрах", () => {
	it("поток слов: начала не убывают, конец после начала", () => {
		expect(words.length).toBeGreaterThan(1000);
		words.forEach((w, i) => {
			expect(w.endMs).toBeGreaterThan(w.startMs);
			if (i)
				expect(w.startMs).toBeGreaterThanOrEqual(words[i - 1]?.startMs ?? 0);
		});
	});

	it("пометок и `>>` в потоке нет, смена говорящего отмечена", () => {
		expect(words.some((w) => /[[\]]|>>/.test(w.text))).toBe(false);
		expect(words.filter((w) => w.turn).length).toBeGreaterThan(0);
	});

	it("одно слово — один токен, и в склейке фразы тоже", () => {
		for (const w of words) expect(tokenize(w.text)).toHaveLength(1);
		for (const cue of cues)
			expect(tokenize(cue.text)).toHaveLength(wordCount(cue.id) ?? -1);
	});
});

describe("segmentWords на настоящих автосубтитрах", () => {
	it("фразы покрывают поток по порядку, без дыр и наложений; id — диапазоны", () => {
		let next = 0;
		for (const cue of cues) {
			const range = wordRange(cue.id);
			expect(range?.[0]).toBe(next);
			next = (range?.[1] ?? -1) + 1;
			const first = words[range?.[0] ?? -1];
			const last = words[range?.[1] ?? -1];
			expect(cue).toMatchObject({
				startMs: first?.startMs,
				endMs: last?.endMs,
			});
		}
		expect(next).toBe(words.length);
	});

	it("пунктуация есть: фраза кончается на конце предложения или делит длинное", () => {
		const ends = cues.filter((cue) => /[.?!]["”]?$/.test(cue.text)).length;
		expect(ends / cues.length).toBeGreaterThan(0.4);
		for (const cue of cues)
			expect(wordCount(cue.id)).toBeLessThanOrEqual(MAX_WORDS);
		// Конец предложения внутри фразы не остаётся: он всегда граница.
		for (const cue of cues)
			expect(
				cue.text
					.split(" ")
					.slice(0, -1)
					.some((w) => /[.?!]$/.test(w)),
			).toBe(false);
	});

	it("смена говорящего — всегда начало фразы", () => {
		words.forEach((w, i) => {
			if (w.turn)
				expect(cues.some((cue) => wordRange(cue.id)?.[0] === i)).toBe(true);
		});
	});

	it("фразы выглядят как фразы: медиана 6–14 слов", () => {
		const sizes = cues
			.map((cue) => wordCount(cue.id) ?? 0)
			.sort((a, b) => a - b);
		const median = sizes[sizes.length >> 1] ?? 0;
		expect(median).toBeGreaterThanOrEqual(6);
		expect(median).toBeLessThanOrEqual(14);
	});

	it("очистка не меняет ни одной фразы: номера слов остаются номерами токенов", () => {
		expect(cleanCues(cues)).toEqual(cues);
	});
});

describe("segmentWords: эвристика", () => {
	const PAUSE_STEP = PAUSE_MS + WORD_MS;

	it("без пунктуации режет по паузе ≥ 600 мс, 599 — нет", () => {
		expect(
			ranges(stream(8, 300, { 3: PAUSE_STEP - 1, 6: PAUSE_STEP })),
		).toEqual([
			[0, 5],
			[6, 7],
		]);
	});

	it("с пунктуацией режет по концу предложения, а не по паузе", () => {
		const list = stream(8, 300, { 3: PAUSE_STEP * 2 });
		for (const i of [1, 4]) list[i] = { ...(list[i] as AsrWord), text: "end." };
		expect(ranges(list)).toEqual([
			[0, 1],
			[2, 4],
			[5, 7],
		]);
	});

	it("смена говорящего — граница", () => {
		const list = stream(5);
		list[2] = { ...(list[2] as AsrWord), turn: true };
		expect(ranges(list)).toEqual([
			[0, 1],
			[2, 4],
		]);
	});

	it("монолог без пауз длиннее потолка делится по самой длинной паузе", () => {
		expect(ranges(stream(30, 300, { 12: 700 }))).toEqual([
			[0, 11],
			[12, 29],
		]);
	});

	it("длинное предложение делится по запятой", () => {
		const list = stream(24, 300);
		list[23] = { ...(list[23] as AsrWord), text: "end." };
		list[9] = { ...(list[9] as AsrWord), text: "so," };
		expect(ranges(list)).toEqual([
			[0, 9],
			[10, 23],
		]);
	});

	it("одно слово и пустой поток", () => {
		expect(ranges(stream(1))).toEqual([[0, 0]]);
		expect(segmentWords([])).toEqual([]);
	});
});

describe("asrCueId и wordRange", () => {
	it("туда и обратно", () => {
		expect(wordRange(asrCueId(12, 27))).toEqual([12, 27]);
		expect(wordCount("12-27")).toBe(16);
	});

	it("id реплики от людей и мусор — null", () => {
		for (const id of ["7", "", "3-1", "a-b", "1-2-3"])
			expect(wordRange(id)).toBeNull();
	});
});
