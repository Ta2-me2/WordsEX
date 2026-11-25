import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseSrt } from "../../src/core/formats/srt";

const fixture = (name: string) =>
	readFileSync(resolve("tests/fixtures", name), "utf8");

describe("parseSrt на образце", () => {
	it("теги, {\\an8}, настройки после времени, пропущенный номер, пустая строка внутри текста", () => {
		expect(parseSrt(fixture("formats-sample.srt"))).toEqual([
			{ id: "0", startMs: 1000, endMs: 3000, text: "Hello there." },
			{ id: "1", startMs: 4000, endMs: 6000, text: "Top line" },
			{
				id: "2",
				startMs: 7000,
				endMs: 9500,
				text: "- Run!\n- Where?",
			},
			{
				id: "3",
				startMs: 13_000,
				endMs: 14_000,
				text: "Line one\nLine after blank",
			},
			{ id: "4", startMs: 3_723_004, endMs: 3_725_000, text: "Tom & Jerry" },
		]);
	});
});

describe("parseSrt: кривые файлы", () => {
	it("BOM, \\r\\n, две пустые строки подряд, без номеров", () => {
		const text =
			"﻿00:00:01,000 --> 00:00:02,000\r\nA\r\n\r\n\r\n00:00:03,000 --> 00:00:04,000\r\nB\r\n";
		expect(parseSrt(text).map((c) => c.text)).toEqual(["A", "B"]);
	});

	it("реплика из одного числа не принимается за номер", () => {
		const text =
			"1\n00:00:01,000 --> 00:00:02,000\n42\n\n2\n00:00:03,000 --> 00:00:04,000\nB";
		expect(parseSrt(text).map((c) => c.text)).toEqual(["42", "B"]);
	});

	it("старые переводы строки \\r", () => {
		const text =
			"1\r00:00:01,000 --> 00:00:02,000\rHello\r\r2\r00:00:03,000 --> 00:00:04,000\rWorld\r";
		expect(parseSrt(text).map((c) => c.text)).toEqual(["Hello", "World"]);
	});

	it("точка вместо запятой и часы больше 99 минут", () => {
		const { 0: cue } = parseSrt("1\n99:59:59.999 --> 100:00:01.000\nLate\n");
		expect(cue).toMatchObject({ startMs: 359_999_999, endMs: 360_001_000 });
	});

	it("реплики не по порядку встают по времени", () => {
		const text =
			"1\n00:00:05,000 --> 00:00:06,000\nB\n\n2\n00:00:01,000 --> 00:00:02,000\nA\n";
		expect(parseSrt(text).map((c) => [c.id, c.text])).toEqual([
			["0", "A"],
			["1", "B"],
		]);
	});

	it("пустой текст — пустой список", () => {
		expect(parseSrt("")).toEqual([]);
		expect(parseSrt("not subtitles")).toEqual([]);
	});
});
