import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAss } from "../../src/core/formats/ass";

const fixture = (name: string) =>
	readFileSync(resolve("tests/fixtures", name), "utf8");

describe("parseAss на образце", () => {
	it("Dialogue, \\N, теги, рисунок, комментарий, слои, запятая в тексте", () => {
		expect(parseAss(fixture("formats-sample.ass"))).toEqual([
			{
				id: "0",
				startMs: 1000,
				endMs: 3000,
				text: "Hello\nthere",
				speakers: ["Rita", "Rita"],
			},
			{
				id: "1",
				startMs: 5000,
				endMs: 7500,
				text: "Second line, with comma",
			},
			{ id: "2", startMs: 10_000, endMs: 11_000, text: "Hard space" },
			{ id: "3", startMs: 3_723_450, endMs: 3_724_000, text: "Late" },
		]);
	});
});

describe("parseAss: варианты", () => {
	it("SSA: Marked вместо Layer", () => {
		const text = [
			"[Script Info]",
			"ScriptType: v4.00",
			"",
			"[Events]",
			"Format: Marked, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
			"Dialogue: Marked=0,0:00:01.00,0:00:02.00,*Default,,0000,0000,0000,,Hi",
		].join("\n");
		expect(parseAss(text)).toEqual([
			{ id: "0", startMs: 1000, endMs: 2000, text: "Hi" },
		]);
	});

	it("без Format: порядок полей по умолчанию", () => {
		const text = "Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Hi, you";
		expect(parseAss(text)).toEqual([
			{ id: "0", startMs: 1000, endMs: 2000, text: "Hi, you" },
		]);
	});

	it("Format из раздела стилей порядок событий не меняет", () => {
		const text = [
			"[V4+ Styles]",
			"Format: Name, Fontname",
			"[Events]",
			"Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Hi",
		].join("\n");
		expect(parseAss(text).map((c) => c.text)).toEqual(["Hi"]);
	});

	it("CRLF и BOM", () => {
		const text =
			"﻿[Events]\r\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\r\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Hi\r\n";
		expect(parseAss(text).map((c) => c.text)).toEqual(["Hi"]);
	});

	it("строка с недостающими полями и без времени пропускается", () => {
		const text = [
			"Dialogue: 0,0:00:01.00",
			"Dialogue: 0,bad,0:00:02.00,Default,,0,0,0,,X",
		].join("\n");
		expect(parseAss(text)).toEqual([]);
	});
});
