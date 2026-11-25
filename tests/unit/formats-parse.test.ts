// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseSubtitleFile } from "../../src/core/formats/parse";
import { sniffFormat } from "../../src/core/formats/sniff";

const fixture = (name: string) =>
	readFileSync(resolve("tests/fixtures", name), "utf8");

describe("sniffFormat: по содержимому", () => {
	it("SRT без номера первой реплики", () => {
		expect(sniffFormat("00:00:01,000 --> 00:00:02,000\nHi")).toBe("srt");
	});
	it("SRT с номером и \\r\\n", () => {
		expect(sniffFormat("1\r\n00:00:01,000 --> 00:00:02,000\r\nHi")).toBe("srt");
	});
	it("VTT без заголовка", () => {
		expect(sniffFormat("00:01.000 --> 00:02.000\nHi")).toBe("vtt");
	});
	it("VTT при типе ответа octet-stream (Alloha)", () => {
		expect(
			sniffFormat(
				"WEBVTT\n\n00:01.000 --> 00:02.000\nHi",
				"application/octet-stream",
			),
		).toBe("vtt");
	});
	it("VTT с BOM", () => {
		expect(sniffFormat("﻿WEBVTT\n")).toBe("vtt");
	});
	it("SRT, где время появляется не сразу", () => {
		expect(sniffFormat("1\n\n2\n00:00:01,000 --> 00:00:02,000\nHi")).toBe(
			"srt",
		);
	});
	it("не субтитры", () => {
		expect(sniffFormat("hello world")).toBe("unknown");
		expect(sniffFormat("", "text/vtt")).toBe("unknown");
	});
});

describe("parseSubtitleFile", () => {
	it("WebVTT", () => {
		const file = parseSubtitleFile(fixture("formats-dexter.vtt"));
		expect(file).toMatchObject({ format: "vtt", lang: "en", textType: null });
		expect(file?.cues).toHaveLength(8);
	});

	it("SRT", () => {
		const file = parseSubtitleFile(fixture("formats-sample.srt"));
		expect(file).toMatchObject({ format: "srt", lang: null });
		expect(file?.cues).toHaveLength(5);
	});

	it("ASS", () => {
		const file = parseSubtitleFile(fixture("formats-sample.ass"));
		expect(file).toMatchObject({ format: "ass", lang: null });
		expect(file?.cues).toHaveLength(4);
	});

	it("TTML Netflix: язык и тип дорожки", () => {
		const file = parseSubtitleFile(fixture("netflix-cc.ttml"));
		expect(file).toMatchObject({ format: "ttml", lang: "en", textType: "CC" });
		expect(file?.cues).toHaveLength(34);
	});

	it("образец с BOM и \\r\\n", () => {
		const text = `﻿${fixture("formats-sample.srt").replace(/\n/g, "\r\n")}`;
		expect(parseSubtitleFile(text)?.cues).toHaveLength(5);
	});

	it.each([
		["плейлист", "#EXTM3U\n#EXT-X-VERSION:3\n"],
		["JSON", '{"a":1}'],
		["мусор", "hello world"],
		["пусто", ""],
	])("%s — не субтитры", (_, text) =>
		expect(parseSubtitleFile(text)).toBeNull(),
	);
});
