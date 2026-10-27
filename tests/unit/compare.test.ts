import { describe, expect, it } from "vitest";
import { geminiInfo } from "../../src/adapters/translators/gemini";
import { type AsrWord, asrCueId, segmentWords } from "../../src/core/asr";
import {
	BUDGET_USD,
	type CompareUnit,
	costPer60,
	type EpisodeReport,
	pairUnits,
	pickRecord,
	refusalRate,
	refusalStats,
	sampleUnits,
	seedOf,
	summaryMarkdown,
	tally,
	type Vote,
} from "../../src/core/compare";
import type { Cue } from "../../src/core/cues";
import type {
	CueTranslation,
	TranslationRecord,
} from "../../src/core/translation";
import type { UsageRow } from "../../src/core/usage";

const record = (
	provider: string,
	byCue: Record<string, CueTranslation>,
	promptVersion = 1,
): TranslationRecord => ({
	key: `t:${provider}:m:${promptVersion}`,
	trackKey: "t",
	provider,
	model: "m",
	promptVersion,
	byCue,
	batches: [],
});
const ru = (text: string, idioms = false): CueTranslation => ({
	ru: text,
	idioms: idioms ? [{ tokens: [0], expr: "x", meaning: "y" }] : [],
});

const cues: Cue[] = ["One.", "Two.", "Three.", "Four."].map((text, i) => ({
	id: String(i + 1),
	startMs: i * 1000,
	endMs: i * 1000 + 900,
	text,
}));

describe("pairUnits: реплики от людей", () => {
	it("пара на каждую реплику с переводом у обоих; соседи — для контекста", () => {
		const a = record("anthropic", {
			1: ru("Один."),
			2: ru("Два.", true),
			3: ru("Три."),
			4: ru("Четыре."),
		});
		const b = record("gemini", {
			1: ru("Раз."),
			2: ru("Два!"),
			3: ru("Три!"),
			4: ru("Четыре!"),
		});
		const { units, excluded } = pairUnits({ cues }, a, b);
		expect(excluded).toBe(0);
		expect(units.map((u) => u.id)).toEqual(["1", "2", "3", "4"]);
		expect(units[1]).toEqual({
			id: "2",
			en: "Two.",
			a: "Два.",
			b: "Два!",
			idioms: true,
			before: "One.",
			after: "Three.",
		});
		expect(units[0]?.before).toBeUndefined();
	});

	it("запасной перевод и пропуск у любого — не в парах, но посчитаны", () => {
		const a = record("anthropic", {
			1: ru("Один."),
			2: { ...ru("Два."), fallback: "refusal" },
			3: ru("Три."),
		});
		const b = record("gemini", {
			1: ru("Раз."),
			2: ru("Два."),
			3: { ...ru("Три."), fallback: "limit" },
			4: ru("Четыре."),
		});
		const { units, excluded } = pairUnits({ cues }, a, b);
		expect(units.map((u) => u.id)).toEqual(["1"]);
		expect(excluded).toBe(3);
		// Контекст — соседняя реплика, даже исключённая.
		expect(units[0]?.after).toBe("Two.");
	});
});

describe("pairUnits: автосубтитры — нарезка у провайдеров своя", () => {
	// 12 слов, эвристика — 0-3, 4-7, 8-11.
	const words: AsrWord[] = Array.from({ length: 12 }, (_, i) => ({
		text: `w${i}${i % 4 === 3 ? "." : ""}`,
		startMs: i * 300,
		endMs: i * 300 + 300,
	}));
	const heuristic = segmentWords(words);
	const phrase = (from: number, to: number, text: string, idioms = false) =>
		[
			asrCueId(from, to),
			{ ...ru(text, idioms), en: `en ${from}-${to}` },
		] as const;

	it("эвристика на фикстуре — три фразы по предложениям", () => {
		expect(heuristic.map((c) => c.id)).toEqual(["0-3", "4-7", "8-11"]);
	});

	it("блоки склеиваются до общей границы и покрывают поток без дыр", () => {
		// A: 0-2 | 3-7 (нарезка LLM), 8-11 — эвристика без нарезки.
		const a = record(
			"anthropic",
			Object.fromEntries([
				phrase(0, 2, "А1"),
				phrase(3, 7, "А2"),
				["8-11", ru("А3")],
			]),
		);
		// B: 0-4 | 5-7 | 8-9 | 10-11.
		const b = record(
			"gemini",
			Object.fromEntries([
				phrase(0, 4, "Б1"),
				phrase(5, 7, "Б2"),
				phrase(8, 9, "Б3", true),
				phrase(10, 11, "Б4"),
			]),
		);
		const { units, excluded } = pairUnits({ cues: heuristic, words }, a, b);
		expect(excluded).toBe(0);
		expect(units.map((u) => u.id)).toEqual(["0-7", "8-11"]);
		expect(units[0]).toMatchObject({
			en: "w0 w1 w2 w3. w4 w5 w6 w7.",
			a: "А1 А2",
			b: "Б1 Б2",
			idioms: false,
			after: "w8 w9 w10 w11.",
		});
		expect(units[1]).toMatchObject({ a: "А3", b: "Б3 Б4", idioms: true });
	});

	it("запасная фраза внутри блока исключает весь блок", () => {
		const a = record(
			"anthropic",
			Object.fromEntries([
				["0-3", ru("А1")],
				["4-7", { ...ru("А2"), fallback: "network" }],
				["8-11", ru("А3")],
			]),
		);
		const b = record(
			"gemini",
			Object.fromEntries([phrase(0, 7, "Б1"), phrase(8, 11, "Б2")]),
		);
		const { units, excluded } = pairUnits({ cues: heuristic, words }, a, b);
		expect(units.map((u) => u.id)).toEqual(["8-11"]);
		expect(excluded).toBe(1);
	});
});

const unit = (i: number, idioms: boolean): CompareUnit => ({
	id: String(i),
	en: `e${i}`,
	a: `a${i}`,
	b: `b${i}`,
	idioms,
});

describe("sampleUnits", () => {
	const many = Array.from({ length: 200 }, (_, i) => unit(i, i % 5 === 0));

	it("25 разных пар, половина с идиомами, когда их хватает", () => {
		const sample = sampleUnits(many, 1);
		expect(sample).toHaveLength(25);
		expect(new Set(sample.map((s) => s.unit.id)).size).toBe(25);
		// Случайная половина тоже может зацепить идиомы.
		expect(sample.filter((s) => s.unit.idioms).length).toBeGreaterThanOrEqual(
			13,
		);
	});

	it("идиом мало — добираем случайными", () => {
		const few = Array.from({ length: 60 }, (_, i) => unit(i, i < 3));
		const sample = sampleUnits(few, 7);
		expect(sample).toHaveLength(25);
		expect(sample.filter((s) => s.unit.idioms).length).toBe(3);
	});

	it("пар меньше 25 — берём все", () => {
		expect(sampleUnits(many.slice(0, 10), 3)).toHaveLength(10);
	});

	it("одно зерно — та же выборка и стороны; другое — другая", () => {
		expect(sampleUnits(many, 42)).toEqual(sampleUnits(many, 42));
		expect(sampleUnits(many, 43)).not.toEqual(sampleUnits(many, 42));
	});

	it("стороны распределены: не всё A слева", () => {
		const flips = sampleUnits(many, seedOf("youtube:x:en.asr")).filter(
			(s) => s.flip,
		).length;
		expect(flips).toBeGreaterThan(5);
		expect(flips).toBeLessThan(20);
	});
});

describe("tally", () => {
	it.each<[boolean, Vote, keyof ReturnType<typeof tally>]>([
		[false, "left", "a"],
		[false, "right", "b"],
		[true, "left", "b"],
		[true, "right", "a"],
		[true, "same", "same"],
		[false, "bad", "bad"],
	])("flip %s, голос %s → %s", (flip, vote, key) => {
		expect(tally([{ flip, vote }])[key]).toBe(1);
	});

	it("пары без голоса не считаются", () => {
		expect(
			tally([{ flip: false }, { flip: true, vote: "left" }, { flip: false }]),
		).toEqual({ a: 0, b: 1, same: 0, bad: 0 });
	});
});

describe("refusalStats", () => {
	it("по причинам запасного и без перевода; доля — отказ и невалидный", () => {
		const stats = refusalStats(
			{ cues: [...cues, { ...cues[0], id: "5" } as Cue] },
			record("anthropic", {
				1: { ...ru("x"), fallback: "refusal" },
				2: { ...ru("x"), fallback: "invalid" },
				3: { ...ru("x"), fallback: "limit" },
				4: { ...ru("x"), fallback: "network" },
			}),
		);
		expect(stats).toEqual({
			total: 5,
			refusal: 1,
			invalid: 1,
			limit: 1,
			network: 1,
			missing: 1,
		});
		expect(refusalRate(stats)).toBeCloseTo(0.4);
	});
});

const usage = (
	tokensIn: number,
	tokensOut: number,
	costUsd: number,
): UsageRow => ({
	videoKey: "youtube:x",
	kind: "batch",
	provider: "gemini",
	model: "gemini-3.5-flash-lite",
	tokensIn,
	tokensOut,
	costUsd,
	at: 0,
});

describe("costPer60", () => {
	it("Claude — по costUsd из usage", () => {
		const cost = costPer60([usage(10_000, 5_000, 0.004), usage(1, 1, 0.006)]);
		expect(cost).toMatchObject({
			requests: 2,
			tokensIn: 10_001,
			tokensOut: 5_001,
		});
		expect(cost.usd).toBeCloseTo(0.01);
		expect(cost.month).toBeCloseTo(0.6);
		expect(cost.withinBudget).toBe(true);
	});

	it("бесплатный Gemini — по платной цене 3.5; замер этапа 10b ≈ $0,08 и ≈ $4,8 × 60", () => {
		const price = geminiInfo("gemini-3.5-flash-lite", false).price;
		const cost = costPer60([usage(37_500, 27_700, 0)], price);
		expect(cost.usd).toBeCloseTo(0.0805, 4);
		expect(cost.month).toBeCloseTo(4.83, 2);
		expect(cost.withinBudget).toBe(true);
	});

	it(`ровно $${BUDGET_USD} в месяц — в бюджете, дороже — нет`, () => {
		const price = { input: 0, output: 1, cacheRead: 0, cacheWrite: 0 };
		const perEpisode = (BUDGET_USD / 60) * 1e6;
		expect(costPer60([usage(0, perEpisode, 0)], price).withinBudget).toBe(true);
		expect(costPer60([usage(0, perEpisode + 100, 0)], price).withinBudget).toBe(
			false,
		);
	});
});

describe("pickRecord", () => {
	it("последняя версия промпта провайдера; при равной — где переведено больше", () => {
		const old = record("anthropic", { 1: ru("x"), 2: ru("y") }, 2);
		const small = record("anthropic", { 1: ru("x") }, 3);
		const big = {
			...record("anthropic", { 1: ru("x"), 2: ru("y") }, 3),
			key: "big",
		};
		const other = record("gemini", { 1: ru("x") }, 9);
		expect(pickRecord([old, small, big, other], "anthropic")).toBe(big);
		expect(pickRecord([old], "gemini")).toBeNull();
	});
});

describe("summaryMarkdown", () => {
	it("серии, счёт, отказы, токены и цена × 60", () => {
		const side = (label: string, usd: number) => ({
			label,
			refusals: {
				total: 100,
				refusal: 2,
				invalid: 0,
				limit: 0,
				network: 0,
				missing: 0,
			},
			cost: costPer60([usage(20_000, 10_000, usd)]),
		});
		const episodes: EpisodeReport[] = [
			{
				title: "Сериал S1E1",
				score: { a: 12, b: 8, same: 4, bad: 1 },
				a: side("Claude Haiku 5.5", 0.02),
				b: side("Gemini 3.5 Flash-Lite", 0.2),
			},
		];
		expect(summaryMarkdown(episodes)).toBe(
			[
				"- **Сериал S1E1.** Счёт: Claude Haiku 5.5 — 12, Gemini 3.5 Flash-Lite — 8, одинаково — 4, оба плохо — 1.",
				"  - Claude Haiku 5.5: отказ 2, невалидно 0, лимит 0, сеть 0, без перевода 0 из 100 (2.0%); 1 запросов, вход 20.0 тыс., выход 10.0 тыс., $0.020 за серию, × 60 — $1.200.",
				"  - Gemini 3.5 Flash-Lite: отказ 2, невалидно 0, лимит 0, сеть 0, без перевода 0 из 100 (2.0%); 1 запросов, вход 20.0 тыс., выход 10.0 тыс., $0.200 за серию, × 60 — $12.000 (дороже $7).",
				"- **Всего.** Claude Haiku 5.5 — 12, Gemini 3.5 Flash-Lite — 8, одинаково — 4, оба плохо — 1. Средняя серия × 60: Claude Haiku 5.5 — $1.200, Gemini 3.5 Flash-Lite — $12.000.",
			].join("\n"),
		);
	});
});
