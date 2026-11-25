import { describe, expect, it } from "vitest";
import {
	decodeSubtitleBytes,
	finalizeCues,
	normalizeText,
	parseClock,
	parseTimingLine,
	plainText,
} from "../../src/core/formats/text";

describe("parseClock", () => {
	it.each<[string, number]>([
		["01:02:03,004", 3_723_004],
		["51:26.042", 3_086_042],
		["75:12.250", 4_512_250],
		["0:00:05.00", 5000],
		["0:00:05.5", 5500],
		["00:01.25", 1250],
		["1:02:03.45", 3_723_450],
	])("%s → %i мс", (value, ms) => expect(parseClock(value)).toBe(ms));

	it.each(["abc", "", "12", "1:2.000", "00:01"])("не время: %j", (value) =>
		expect(parseClock(value)).toBeNull(),
	);
});

describe("parseTimingLine", () => {
	it("время и настройки после него", () => {
		expect(
			parseTimingLine("00:10.000 --> 00:12.000 align:start position:10%"),
		).toEqual({ startMs: 10_000, endMs: 12_000 });
		expect(
			parseTimingLine("00:00:07,000 --> 00:00:09,500 X1:100 X2:200"),
		).toEqual({ startMs: 7000, endMs: 9500 });
	});
	it("не строка тайминга", () => {
		expect(parseTimingLine("Hello")).toBeNull();
		expect(parseTimingLine("00:01.000 -> 00:02.000")).toBeNull();
		expect(parseTimingLine("12")).toBeNull();
	});
});

describe("normalizeText", () => {
	it("BOM и переводы строк", () => {
		expect(normalizeText("﻿a\r\nb\rc\n")).toBe("a\nb\nc\n");
	});
});

describe("plainText", () => {
	it.each<[string, string]>([
		["<i>Hi</i>", "Hi"],
		["<b>a</b> <u>b</u>", "a b"],
		["<c.yellow>x</c>", "x"],
		["<lang en>here</lang>", "here"],
		["<v Deb>Open</v>", "Open"],
		['<font color="#fff">Top</font>', "Top"],
		["a<00:01.000>b", "ab"],
		["{\\an8}Up", "Up"],
		["{\\i1}Hello{\\i0}", "Hello"],
		["漢字<rt>kanji</rt>", "漢字"],
		["Tom &amp; Jerry", "Tom & Jerry"],
		["&lt;i&gt;", "<i>"],
		["&quot;a&quot; &apos;b&apos;", `"a" 'b'`],
		["a&nbsp;b", "a b"],
		["a&lrm;b&rlm;", "ab"],
		["&#65;&#x42;", "AB"],
		["&unknown;", "&unknown;"],
		["a < b and c > d", "a < b and c > d"],
	])("%j → %j", (from, to) => expect(plainText(from)).toBe(to));
});

describe("decodeSubtitleBytes", () => {
	it("UTF-8 с BOM — BOM срезан", () => {
		const bytes = Buffer.from("﻿WEBVTT\n", "utf8");
		expect(decodeSubtitleBytes(bytes)).toBe("WEBVTT\n");
	});
	it("UTF-16LE с BOM", () => {
		const bytes = Buffer.from("﻿WEBVTT\nПривет", "utf16le");
		expect(decodeSubtitleBytes(bytes)).toBe("WEBVTT\nПривет");
	});
	it("UTF-8 без BOM", () => {
		expect(decodeSubtitleBytes(Buffer.from("café", "utf8"))).toBe("café");
	});
	it("windows-1251, когда не UTF-8", () => {
		const bytes = new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]);
		expect(decodeSubtitleBytes(bytes)).toBe("Привет");
	});
	it("принимает и ArrayBuffer", () => {
		const bytes = new TextEncoder().encode("abc");
		expect(decodeSubtitleBytes(bytes.buffer)).toBe("abc");
	});
});

describe("finalizeCues", () => {
	const line = (text: string, speaker: string | null = null) => ({
		text,
		speaker,
	});

	it("сортировка по началу, id по порядку", () => {
		const cues = finalizeCues([
			{ startMs: 5000, endMs: 6000, lines: [line("b")] },
			{ startMs: 1000, endMs: 2000, lines: [line("a")] },
		]);
		expect(cues).toEqual([
			{ id: "0", startMs: 1000, endMs: 2000, text: "a" },
			{ id: "1", startMs: 5000, endMs: 6000, text: "b" },
		]);
	});

	it("равные начала сохраняют порядок файла", () => {
		const cues = finalizeCues([
			{ startMs: 1000, endMs: 2000, lines: [line("first")] },
			{ startMs: 1000, endMs: 2500, lines: [line("second")] },
		]);
		expect(cues.map((c) => c.text)).toEqual(["first", "second"]);
	});

	it("точный дубль выпадает, разное окончание — нет", () => {
		const cues = finalizeCues([
			{ startMs: 1000, endMs: 2000, lines: [line("a")] },
			{ startMs: 1000, endMs: 2000, lines: [line("a")] },
			{ startMs: 1000, endMs: 2100, lines: [line("a")] },
		]);
		expect(cues).toHaveLength(2);
	});

	it("пустые реплики и нулевая длина выпадают", () => {
		const cues = finalizeCues([
			{ startMs: 0, endMs: 1000, lines: [line("  "), line("<i></i>")] },
			{ startMs: 2000, endMs: 2000, lines: [line("zero")] },
			{ startMs: 3000, endMs: 2000, lines: [line("back")] },
			{ startMs: 4000, endMs: 5000, lines: [line("ok")] },
		]);
		expect(cues.map((c) => c.text)).toEqual(["ok"]);
		expect(cues[0]?.id).toBe("0");
	});

	it("пустая строка выпадает вместе со своим говорящим", () => {
		const [cue] = finalizeCues([
			{
				startMs: 0,
				endMs: 1000,
				lines: [line("", "Ghost"), line("Hi", "Deb")],
			},
		]);
		expect(cue).toMatchObject({ text: "Hi", speakers: ["Deb"] });
	});

	it("speakers только если есть хоть один говорящий", () => {
		const [plain, voiced] = finalizeCues([
			{ startMs: 0, endMs: 1000, lines: [line("a"), line("b")] },
			{ startMs: 2000, endMs: 3000, lines: [line("a"), line("b", "X")] },
		]);
		expect(plain).not.toHaveProperty("speakers");
		expect(voiced?.speakers).toEqual([null, "X"]);
	});

	it("теги и сущности убраны, пробелы сжаты", () => {
		const [cue] = finalizeCues([
			{ startMs: 0, endMs: 1000, lines: [line("<i>Tom  &amp;   Jerry</i>")] },
		]);
		expect(cue?.text).toBe("Tom & Jerry");
	});
});
