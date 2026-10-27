import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	coverage,
	coverageMarkdown,
	mergeCounts,
	wordCounts,
} from "../../src/core/coverage";
import type { Cue } from "../../src/core/cues";
import { bundleReader, lookup } from "../../src/core/dictionary";
import { createCollector } from "../../tools/build-dictionary/build";

const cue = (text: string, id = "1"): Cue => ({
	id,
	startMs: 0,
	endMs: 1000,
	text,
});

const reader = (() => {
	const collector = createCollector();
	for (const line of readFileSync("tests/fixtures/kaikki-sample.jsonl", "utf8")
		.split("\n")
		.filter(Boolean))
		collector.add(JSON.parse(line));
	return bundleReader(collector.finish());
})();
const has = async (word: string) => (await lookup(reader, word)).length > 0;

describe("частоты слов", () => {
	it("регистр и апостроф сводятся, числа не слова", () => {
		const counts = wordCounts([
			cue("Run, run! It’s 10:15."),
			cue("It's 1999, RUN", "2"),
		]);
		expect(Object.fromEntries(counts)).toEqual({ run: 3, "it's": 2 });
	});

	it("дорожки складываются", () => {
		const merged = mergeCounts([
			new Map([["run", 2]]),
			new Map([
				["run", 1],
				["gave", 1],
			]),
		]);
		expect(Object.fromEntries(merged)).toEqual({ run: 3, gave: 1 });
	});
});

describe("покрытие", () => {
	it("формы находятся через словарь, неизвестные — в топе по частоте", async () => {
		const result = await coverage(
			wordCounts([cue("I ran, she gave up. Qwzx qwzx, blorp.")]),
			has,
		);
		expect(result).toMatchObject({
			tokens: 8,
			found: 3,
			words: 7,
			wordsFound: 3,
		});
		// I, ran, gave найдены; she и up — не в маленькой фикстуре; qwzx дважды — первым.
		expect(result.missing).toEqual([
			["qwzx", 2],
			["blorp", 1],
			["she", 1],
			["up", 1],
		]);
	});

	it("пустая дорожка — нули, процент прочерком", async () => {
		const result = await coverage(new Map(), has);
		expect(result.tokens).toBe(0);
		expect(coverageMarkdown([], result)).toContain(
			"| **Итого** | 0 | — | 0 | — |",
		);
	});

	it("отчёт: строка на дорожку, итог и топ ненайденных", async () => {
		const a = await coverage(wordCounts([cue("run run qwzx")]), has);
		const md = coverageMarkdown([{ title: "Серия 1", coverage: a }], a, 1);
		expect(md).toContain("| Серия 1 | 3 | 66.7% | 2 | 50.0% |");
		expect(md).toContain("Не найдены, частые сверху: qwzx 1");
	});
});
