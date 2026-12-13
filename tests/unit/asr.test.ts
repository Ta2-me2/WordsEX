import { describe, expect, it } from "vitest";
import { parseAsrJson3 } from "../../src/adapters/platforms/youtube/json3";
import {
	type AsrWord,
	asrCueId,
	coveredByLlm,
	type LlmPhrase,
	llmPhrases,
	MAX_WORDS,
	PAUSE_MS,
	phrasesOf,
	relocate,
	SILENCE_MS,
	segmentWords,
	splitLong,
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

	it("Н3: с пунктуацией долгая тишина (музыка) — тоже граница; 3 с — да, чуть меньше — нет", () => {
		// Я10a: одиночное слово в 0:00, 48 с [Musik], потом речь — было одной фразой 0:00–0:50.
		const list = stream(8, 300, {
			1: SILENCE_MS + WORD_MS,
			5: SILENCE_MS + WORD_MS - 1,
		});
		list[7] = { ...(list[7] as AsrWord), text: "end." };
		expect(ranges(list)).toEqual([
			[0, 0],
			[1, 7],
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

describe("нарезка LLM поверх эвристики (этап 11b)", () => {
	// 20 слов через 300 мс; эвристика — 4 фразы по 5 слов.
	const list = stream(20);
	const heuristic = segmentWords(
		list.map((w, i) => ({ ...w, text: i % 5 === 4 ? `w${i}.` : w.text })),
	);
	const p = (from: number, to: number): LlmPhrase => ({
		from,
		to,
		text: `P${from}-${to}.`,
	});
	const ids = (cues: { id: string }[]) => cues.map((c) => c.id);

	it("эвристика: 0-4, 5-9, 10-14, 15-19", () => {
		expect(ids(heuristic)).toEqual(["0-4", "5-9", "10-14", "15-19"]);
	});

	it("фразы LLM заменяют покрытые эвристические, тайминги — из слов", () => {
		const cues = phrasesOf(heuristic, list, [p(0, 6), p(7, 9), p(10, 14)]);
		expect(ids(cues)).toEqual(["0-6", "7-9", "10-14", "15-19"]);
		expect(cues[1]).toEqual({
			id: "7-9",
			startMs: list[7]?.startMs,
			endMs: list[9]?.endMs,
			text: "P7-9.",
		});
		expect(cues[3]).toBe(heuristic[3]);
	});

	it("цепочка, не дошедшая до границы эвристики, не применяется", () => {
		expect(ids(phrasesOf(heuristic, list, [p(0, 6)]))).toEqual(ids(heuristic));
		expect(coveredByLlm(heuristic, [p(0, 6)]).size).toBe(0);
	});

	it("фраза, начавшаяся посреди эвристической, не применяется", () => {
		expect(ids(phrasesOf(heuristic, list, [p(2, 9)]))).toEqual(ids(heuristic));
	});

	it("Н3: фраза LLM через тишину ≥ 3 с не применяется; пауза короче — склейка как раньше", () => {
		const marked = (gap: number) =>
			stream(20, 300, { 5: gap }).map((w, i) => ({
				...w,
				text: i % 5 === 4 ? `w${i}.` : w.text,
			}));
		const quiet = marked(SILENCE_MS + WORD_MS + 300);
		const silent = segmentWords(quiet);
		expect(ids(silent)).toEqual(["0-4", "5-9", "10-14", "15-19"]);
		expect(ids(phrasesOf(silent, quiet, [p(0, 9), p(10, 14)]))).toEqual([
			"0-4",
			"5-9",
			"10-14",
			"15-19",
		]);
		expect([...coveredByLlm(silent, [p(0, 9), p(10, 14)])]).toEqual(["10-14"]);

		const short = marked(1000);
		const near = segmentWords(short);
		expect(ids(phrasesOf(near, short, [p(0, 9)]))).toEqual([
			"0-9",
			"10-14",
			"15-19",
		]);
	});

	it("покрытые эвристические — по id", () => {
		expect([...coveredByLlm(heuristic, [p(5, 12), p(13, 14)])]).toEqual([
			"5-9",
			"10-14",
		]);
	});

	it("llmPhrases: только переводы с `en` и id-диапазоном, по порядку слов", () => {
		const map = new Map([
			["10-14", { en: "Ten." }],
			["0-4", { en: "Zero." }],
			["5-9", {}],
			["3", { en: "человеческая реплика" }],
		]);
		expect(llmPhrases(map)).toEqual([
			{ from: 0, to: 4, text: "Zero." },
			{ from: 10, to: 14, text: "Ten." },
		]);
	});

	it("relocate: отметка эвристической фразы переезжает на фразу LLM и обратно", () => {
		const recut = phrasesOf(heuristic, list, [p(5, 7), p(8, 9)]);
		// Отметка на эвристической 5-9, слово 8: фраза LLM 8-9.
		const mark = { startMs: list[8]?.startMs ?? 0, endMs: list[9]?.endMs ?? 0 };
		expect(relocate(mark, recut)).toBe("8-9");
		expect(relocate(mark, heuristic)).toBe("5-9");
		// Отметка на всю эвристическую фразу — к фразе, что перекрывает больше.
		const whole = {
			startMs: list[5]?.startMs ?? 0,
			endMs: list[9]?.endMs ?? 0,
		};
		expect(relocate(whole, recut)).toBe("5-7");
		expect(relocate({ startMs: 99_000, endMs: 99_500 }, recut)).toBeNull();
	});
});

describe("splitLong: потолок фразы LLM", () => {
	const words = (n: number) =>
		Array.from({ length: n }, (_, k) => `w${k}`).join(" ");

	it("25 слов — как есть", () => {
		const phrase = { from: 5, to: 29, text: words(25) };
		expect(splitLong(phrase)).toEqual([phrase]);
	});

	it("без запятых — пополам, каждая часть не длиннее потолка, слова подряд", () => {
		const parts = splitLong({ from: 0, to: 79, text: words(80) });
		expect(
			parts.map((p) => tokenize(p.text).length).every((n) => n <= 25),
		).toBe(true);
		expect(parts[0]?.from).toBe(0);
		expect(parts.at(-1)?.to).toBe(79);
		parts.slice(1).forEach((part, i) => {
			expect(part.from).toBe((parts[i]?.to ?? 0) + 1);
		});
	});

	it("запятая ближе к середине важнее самой середины", () => {
		const list = words(30).split(" ");
		list[9] = "w9,";
		list[25] = "w25,";
		const [first] = splitLong({ from: 0, to: 29, text: list.join(" ") });
		expect(first?.to).toBe(9);
	});

	it("текст не лёг на слова — фразу не трогаем", () => {
		const phrase = { from: 0, to: 3, text: words(30) };
		expect(splitLong(phrase)).toEqual([phrase]);
	});
});
