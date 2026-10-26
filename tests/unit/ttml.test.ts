// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	parseTime,
	parseTtml,
	ttmlEndMs,
} from "../../src/adapters/platforms/netflix/ttml";

const fixture = (name: string) =>
	readFileSync(resolve("tests/fixtures", name), "utf8");

describe("parseTtml на серии Netflix (English CC, первые 3 минуты)", () => {
	const ttml = parseTtml(fixture("netflix-cc.ttml"));

	it("язык и тип дорожки из метаданных", () => {
		expect(ttml.lang).toBe("en");
		expect(ttml.textType).toBe("CC");
	});

	it("все реплики, тики переведены в мс, <br/> — перенос строки", () => {
		expect(ttml.cues).toHaveLength(34);
		expect(ttml.cues[0]).toEqual({
			id: "0",
			startMs: 10010,
			endMs: 12012,
			text: "-[running footsteps]\n-[panting]",
		});
		expect(ttml.cues[1]).toMatchObject({
			startMs: 13222,
			endMs: 15432,
			text: "[boy 1] Hey, Roman! Roman!",
		});
		expect(ttml.cues.at(-1)).toMatchObject({
			id: "33",
			startMs: 178470,
			endMs: 180472,
			text: "[spluttering]",
		});
	});

	it("фразы отсортированы и не пересекаются по началу", () => {
		for (let i = 1; i < ttml.cues.length; i++)
			expect(ttml.cues[i]?.startMs).toBeGreaterThan(
				ttml.cues[i - 1]?.startMs ?? 0,
			);
	});
});

describe("parseTtml: крайние случаи", () => {
	const ttml = parseTtml(fixture("ttml-edge.ttml"));

	it("clock-time, единицы s/ms, вложенные span; пустые и нулевые выпадают; сортировка по началу", () => {
		expect(ttml.lang).toBe("en-US");
		expect(ttml.textType).toBe("SUBTITLES");
		expect(ttml.cues.map((c) => [c.startMs, c.endMs, c.text])).toEqual([
			[1000, 2500, "Two\nlines"],
			[3000, 4000, "Nested spans"],
			[5000, 6500, "Clock time."],
			[7250, 8000, "Offset units."],
		]);
		expect(ttml.cues.map((c) => c.id)).toEqual(["0", "1", "2", "3"]);
	});

	it("не TTML — пусто", () => {
		expect(parseTtml("<html></html>").cues).toEqual([]);
		expect(parseTtml("WEBVTT").cues).toEqual([]);
	});
});

describe("parseTime", () => {
	it.each([
		["10000000t", 10_000_000, 1000],
		["1t", 1, 1000],
		["01:02:03.5", 1, 3_723_500],
		["1.5s", 1, 1500],
		["250ms", 1, 250],
		["garbage", 1, null],
	])("%s при tickRate %d → %s", (value, rate, ms) => {
		expect(parseTime(value, rate)).toBe(ms);
	});
});

describe("ttmlEndMs", () => {
	it("конец последней реплики серии, как у парсера", () => {
		const text = fixture("netflix-cc.ttml");
		const { cues } = parseTtml(text);
		expect(ttmlEndMs(text)).toBe(Math.max(...cues.map((c) => c.endMs)));
	});

	it("не TTML — 0", () => {
		expect(ttmlEndMs("<html></html>")).toBe(0);
	});
});
