import { describe, expect, it } from "vitest";
import { audioPlan, clipBounds } from "../../src/core/audio-plan";
import type { WordRow } from "../../src/core/collection";
import type { Cue } from "../../src/core/cues";
import type { PeekRow } from "../../src/core/diary";

const peek = (over: Partial<PeekRow> = {}): PeekRow => ({
	key: "v:1",
	videoKey: "v",
	cueId: "1",
	trackKey: "v:en.human",
	text: "Could you say that again?",
	startMs: 1000,
	endMs: 3000,
	count: 1,
	firstAt: 0,
	lastAt: 0,
	selected: true,
	...over,
});

const word = (over: Partial<WordRow> = {}): WordRow => ({
	id: "w",
	videoKey: "v",
	cueId: "1",
	startMs: 1000,
	endMs: 3000,
	term: "say",
	lemmas: ["say"],
	meaning: "сказать",
	generalMeanings: [],
	example: "Could you say that again?",
	learning: "en",
	createdAt: 0,
	...over,
});

describe("audioPlan", () => {
	it("слово без клипа — строка с его id", () => {
		expect(audioPlan([word()], [])).toEqual([
			{
				cueId: "1",
				startMs: 1000,
				endMs: 3000,
				text: "Could you say that again?",
				wordIds: ["w"],
				peekKeys: [],
			},
		]);
	});

	it("два слова одной реплики — одна строка", () => {
		const lines = audioPlan(
			[word({ id: "a" }), word({ id: "b", term: "again" })],
			[],
		);
		expect(lines).toHaveLength(1);
		expect(lines[0]?.wordIds).toEqual(["a", "b"]);
	});

	it("слово и фраза с клипом пропущены", () => {
		expect(
			audioPlan(
				[word({ audioKey: "c" })],
				[
					peek({
						cueId: "9",
						key: "v:9",
						startMs: 8000,
						endMs: 9000,
						audioKey: "c",
					}),
				],
			),
		).toEqual([]);
	});

	it("фраза без слова — строка с peekKeys", () => {
		const lines = audioPlan([], [peek()]);
		expect(lines).toHaveLength(1);
		expect(lines[0]?.peekKeys).toEqual(["v:1"]);
		expect(lines[0]?.wordIds).toEqual([]);
	});

	it("фраза с отмеченным словом в той же реплике — только слово", () => {
		const lines = audioPlan([word()], [peek()]);
		expect(lines).toHaveLength(1);
		expect(lines[0]?.wordIds).toEqual(["w"]);
		expect(lines[0]?.peekKeys).toEqual([]);
	});

	it("снятая галочка и пустой текст — строки нет", () => {
		expect(audioPlan([], [peek({ selected: false })])).toEqual([]);
		expect(audioPlan([], [peek({ text: "  " })])).toEqual([]);
	});

	it("порядок по времени", () => {
		const lines = audioPlan(
			[word({ id: "b", cueId: "5", startMs: 9000, endMs: 11000 })],
			[peek({ cueId: "2", key: "v:2", startMs: 4000, endMs: 6000 })],
		);
		expect(lines.map((line) => line.startMs)).toEqual([4000, 9000]);
	});

	it("слово уже экспортировано — клип всё равно нужен", () => {
		expect(audioPlan([word({ exportedAt: 5 })], [])).toHaveLength(1);
	});

	it("автосубтитры: другой cueId с перекрытием от половины — одна строка", () => {
		const lines = audioPlan(
			[word({ cueId: "10" })],
			[peek({ cueId: "20", key: "v:20", startMs: 1200, endMs: 3200 })],
		);
		expect(lines).toHaveLength(1);
		expect(lines[0]?.peekKeys).toEqual([]);
	});
});

describe("clipBounds", () => {
	const line = { cueId: "2", startMs: 4000, endMs: 6000 };
	const cue = (id: string, startMs: number, endMs: number): Cue => ({
		id,
		startMs,
		endMs,
		text: id,
	});

	it("соседей нет — ±250 мс", () => {
		expect(clipBounds(line, [cue("2", 4000, 6000)])).toEqual({
			fromMs: 3750,
			toMs: 6250,
		});
	});

	it("начало ближе 250 мс к нулю — с нуля", () => {
		expect(clipBounds({ cueId: "2", startMs: 100, endMs: 1000 }, [])).toEqual({
			fromMs: 0,
			toMs: 1250,
		});
	});

	it("предыдущая кончилась за 80 мс до начала — режем от её конца", () => {
		expect(clipBounds(line, [cue("1", 1000, 3920)]).fromMs).toBe(3920);
	});

	it("предыдущая заходит внутрь — запаса слева нет", () => {
		expect(clipBounds(line, [cue("1", 1000, 4100)]).fromMs).toBe(4000);
	});

	it("следующая начинается через 100 мс — режем до её начала", () => {
		expect(clipBounds(line, [cue("3", 6100, 8000)]).toMs).toBe(6100);
	});

	it("следующая начинается внутри — запаса справа нет", () => {
		expect(clipBounds(line, [cue("3", 5900, 8000)]).toMs).toBe(6000);
	});

	it("своя реплика в списке соседом не считается", () => {
		expect(
			clipBounds(line, [cue("2", 4000, 6000), cue("9", 20_000, 21_000)]),
		).toEqual({ fromMs: 3750, toMs: 6250 });
	});

	it("далёкие соседи не мешают", () => {
		expect(
			clipBounds(line, [cue("1", 0, 2000), cue("3", 9000, 10_000)]),
		).toEqual({ fromMs: 3750, toMs: 6250 });
	});
});
