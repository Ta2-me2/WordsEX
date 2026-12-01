import { describe, expect, it } from "vitest";
import { parseAsrJson3 } from "../../src/adapters/platforms/youtube/json3";
import { type AsrWord, asrCueId, segmentWords } from "../../src/core/asr";
import { cleanCues } from "../../src/core/clean";
import type { Cue } from "../../src/core/cues";
import { wordsOf } from "../../src/core/practice/marking";
import {
	buildPhrases,
	firstAt,
	isFiller,
	lineKey,
	MAX_ASR_PHRASE,
	planRounds,
	splitAsr,
} from "../../src/core/practice/phrases";
import asr from "../fixtures/json3-asr.json";

const cue = (i: number, startMs: number, endMs: number, text = `line ${i}`) =>
	({ id: String(i), startMs, endMs, text }) satisfies Cue;
const windows = (cues: Cue[], duration?: number) =>
	buildPhrases(cues, undefined, duration).map((p) => [p.fromMs, p.toMs]);

describe("окно звучания", () => {
	it("запас −300/+200", () =>
		expect(windows([cue(0, 1000, 2000)])).toEqual([[700, 2200]]));
	it("у начала видео — не раньше нуля", () =>
		expect(windows([cue(0, 100, 900)])).toEqual([[0, 1100]]));
	it("встык — без запаса", () =>
		expect(windows([cue(0, 1000, 2000), cue(1, 2000, 3000)])).toEqual([
			[700, 2000],
			[2000, 3200],
		]));
	it("зазор 100 мс — запас до соседа", () =>
		expect(windows([cue(0, 1000, 2000), cue(1, 2100, 3000)])).toEqual([
			[700, 2100],
			[2000, 3200],
		]));
	it("наложение — окно не меньше фразы", () =>
		expect(windows([cue(0, 1000, 2500), cue(1, 2000, 3000)])).toEqual([
			[700, 2500],
			[2000, 3200],
		]));
	it("междометие — тоже сосед", () =>
		expect(windows([cue(0, 1000, 2000), cue(1, 2050, 3000, "Oh")])[0]).toEqual([
			700, 2050,
		]));
	it("конец видео: за 0,3 с, поздние фразы выпадают", () => {
		expect(windows([cue(0, 8000, 9900), cue(1, 9500, 9900)], 10_000)).toEqual([
			[7700, 9700],
		]);
		expect(windows([cue(0, 9400, 9950)], 10_000)[0]?.[1]).toBe(9700);
		expect(windows([cue(0, 1000, 2000)], Number.NaN)).toEqual([[700, 2200]]);
		expect(windows([cue(0, 1000, 2000)], 0)).toEqual([[700, 2200]]);
	});
	it("фраза помнит свою реплику", () => {
		const one = cue(0, 1000, 2000);
		expect(buildPhrases([one])[0]?.cue).toBe(one);
	});
	it("порядок — по времени", () =>
		expect(
			buildPhrases([cue(0, 5000, 6000), cue(1, 1000, 2000)]).map((p) => p.id),
		).toEqual(["1", "0"]));
});

describe("очищенные реплики", () => {
	it("♪ и пометки уходят, слова — те же, что у попапа", () => {
		const cues = cleanCues([
			cue(0, 0, 900, "♪ we paint the fence ♪"),
			cue(1, 1000, 1900, "[music]"),
			cue(2, 2000, 2900, "- Are you in?\n- I'm in"),
		]);
		const phrases = buildPhrases(cues);
		expect(phrases.map((p) => p.cueId)).toEqual(["0", "2"]);
		phrases.forEach((p, i) => {
			expect(p.words).toEqual(wordsOf(cues[i]?.text ?? ""));
		});
	});
	it("реплика без слов выпадает", () =>
		expect(buildPhrases([cue(0, 0, 900, "♪♪")])).toEqual([]));
});

// Поток слов; `long` — шаг перед словом с этим номером.
function stream(n: number, long: Record<number, number> = {}, step = 300) {
	const words: AsrWord[] = [];
	let at = 1000;
	for (let i = 0; i < n; i++) {
		at += i ? (long[i] ?? step) : 0;
		words.push({ text: `w${i}`, startMs: at, endMs: at + 250 });
	}
	return words;
}
const whole = (words: AsrWord[]): Cue => ({
	id: asrCueId(0, words.length - 1),
	startMs: words[0]?.startMs ?? 0,
	endMs: words.at(-1)?.endMs ?? 0,
	text: words.map((w) => w.text).join(" "),
});
const starts = (words: AsrWord[]) =>
	splitAsr(whole(words), words).map((p) => p.firstToken);

describe("деление автосубтитров", () => {
	it("12 слов — целая", () =>
		expect(starts(stream(12, { 6: 900 }))).toEqual([0]));
	it("13 — по самой длинной паузе", () =>
		expect(starts(stream(13, { 4: 900, 9: 800 }))).toEqual([0, 4]));
	it("длинная делится дальше, все части не длиннее 12", () => {
		const words = stream(40, { 10: 900, 20: 1200, 33: 700 });
		const phrases = buildPhrases([whole(words)], words);
		expect(phrases.length).toBeGreaterThan(3);
		for (const p of phrases)
			expect(p.words.length).toBeLessThanOrEqual(MAX_ASR_PHRASE);
	});
	it("равные паузы — середина, из двух левая", () => {
		expect(starts(stream(14))).toEqual([0, 7]);
		expect(starts(stream(13))).toEqual([0, 6]);
	});
	it("края короче трёх слов не режутся", () =>
		expect(starts(stream(13, { 2: 2000, 11: 2000, 5: 700 }))).toEqual([0, 5]));
	it("времена равны — целая", () =>
		expect(starts(stream(14, {}, 0))).toEqual([0]));
	it("равные времена в одной части не мешают делить другие", () => {
		const same = Object.fromEntries(
			Array.from({ length: 13 }, (_, i) => [i + 1, 0]),
		);
		expect(starts(stream(30, { ...same, 14: 2000 }))).toEqual([0, 14, 22]);
	});
	it("нет своих слов в потоке — целая", () =>
		expect(splitAsr(whole(stream(14)), [])).toHaveLength(1));
	it("время, номер первого слова и исходная реплика", () => {
		const words = stream(14, { 8: 2000 });
		const [a, b] = buildPhrases([whole(words)], words);
		expect([a?.id, b?.id]).toEqual(["0-13#0", "0-13#1"]);
		expect([a?.cueId, b?.cueId]).toEqual(["0-13", "0-13"]);
		expect([a?.part, a?.parts, b?.part, b?.parts]).toEqual([0, 2, 1, 2]);
		expect(b?.firstToken).toBe(8);
		expect(a?.cue).toEqual(whole(words));
		expect(b?.cue).toBe(a?.cue);
		// Хвост последнего слова перед долгой паузой — не больше секунды.
		expect(a?.endMs).toBe((words[7]?.startMs ?? 0) + 1000);
		expect(b?.startMs).toBe(words[8]?.startMs);
		expect(b?.endMs).toBe(words[13]?.endMs);
	});
	it("дорожка от людей не делится", () =>
		expect(buildPhrases([whole(stream(20))])).toHaveLength(1));

	it("настоящие автосубтитры: части покрывают реплики, номера слов сходятся", () => {
		const words = parseAsrJson3(asr);
		const cues = cleanCues(segmentWords(words));
		const phrases = buildPhrases(cues, words);
		expect(phrases.length).toBeGreaterThan(cues.length);
		const said = new Map<string, string[]>();
		for (const p of phrases) {
			const text = cues.find((c) => c.id === p.cueId)?.text ?? "";
			expect(p.words).toEqual(
				wordsOf(text).slice(p.firstToken, p.firstToken + p.words.length),
			);
			expect(p.words.length).toBeLessThanOrEqual(MAX_ASR_PHRASE);
			expect(p.startMs).toBeLessThan(p.endMs);
			expect(p.fromMs).toBeLessThanOrEqual(p.startMs);
			expect(p.toMs).toBeGreaterThanOrEqual(p.endMs);
			said.set(p.cueId, [...(said.get(p.cueId) ?? []), ...p.words]);
		}
		for (const c of cues) expect(said.get(c.id)).toEqual(wordsOf(c.text));
	});
});

describe("междометия и ключ строки", () => {
	it.each(["Oh, ooh", "La-la-la", "Uh-huh", "Yeah yeah", "Mmm", "Whoa, hey"])(
		"%s — не спрашиваем",
		(text) => expect(isFiller(wordsOf(text))).toBe(true),
	);
	it.each(["Oh no", "Do it", "So", "A", "Who"])("%s — спрашиваем", (text) =>
		expect(isFiller(wordsOf(text))).toBe(false),
	);
	it("пусто — не междометие", () => expect(isFiller([])).toBe(false));
	it("ключ переживает регистр, пунктуацию, перенос и перенарезку", () => {
		expect(lineKey("Don't stop,\nMike!")).toBe("dont stop mike");
		expect(lineKey("don’t stop mike")).toBe("dont stop mike");
	});
});

describe("круги", () => {
	const many = (n: number, kinds = n) =>
		buildPhrases(
			Array.from({ length: n }, (_, i) =>
				cue(i, i * 2000, i * 2000 + 1000, `line ${i % kinds}`),
			),
		);
	it("40 строк — один круг", () =>
		expect(planRounds(many(40), "type")).toEqual([{ from: 0, to: 40 }]));
	it("41 — 20, 20 и 1", () =>
		expect(planRounds(many(41), "type")).toEqual([
			{ from: 0, to: 20 },
			{ from: 20, to: 40 },
			{ from: 40, to: 41 },
		]));
	it("повторы: звучат — не в счёт, пишутся — в счёт", () => {
		expect(planRounds(many(45, 22), "play")).toHaveLength(1);
		expect(planRounds(many(45, 22), "type")).toHaveLength(3);
	});
	it("засчитанные раньше не в счёт", () => {
		const known = new Set(many(5).map((p) => p.key));
		expect(planRounds(many(45), "play", { known })).toHaveLength(1);
		expect(planRounds(many(45), "type", { known })).toHaveLength(3);
	});
	it("с места", () =>
		expect(planRounds(many(45), "type", { from: 10 })).toEqual([
			{ from: 10, to: 45 },
		]));
	it("спрашивать нечего", () => {
		expect(planRounds([], "play")).toEqual([]);
		expect(planRounds(buildPhrases([cue(0, 0, 900, "Oh")]), "type")).toEqual(
			[],
		);
	});
	it("границы без дыр и с междометиями", () => {
		const cues = Array.from({ length: 100 }, (_, i) =>
			cue(i, i * 2000, i * 2000 + 1000, i % 2 ? `line ${i}` : "Oh"),
		);
		const phrases = buildPhrases(cues);
		const rounds = planRounds(phrases, "play");
		expect(rounds).toHaveLength(3);
		expect(rounds[0]?.from).toBe(0);
		expect(rounds.at(-1)?.to).toBe(100);
		rounds.forEach((r, i) => {
			if (i) expect(r.from).toBe(rounds[i - 1]?.to);
		});
	});
	it("firstAt — первая незакончившаяся", () => {
		const phrases = many(3);
		expect(firstAt(phrases, 0)).toBe(0);
		expect(firstAt(phrases, 1000)).toBe(1);
		expect(firstAt(phrases, 99_000)).toBe(3);
	});
});
