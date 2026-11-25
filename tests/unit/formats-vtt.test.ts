import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseVtt } from "../../src/core/formats/vtt";

const fixture = (name: string) =>
	readFileSync(resolve("tests/fixtures", name), "utf8");

describe("parseVtt на образце dexterfan.me", () => {
	const file = parseVtt(fixture("formats-dexter.vtt"));

	it("язык из заголовка, карты времени нет", () => {
		expect(file.lang).toBe("en");
		expect(file.timestampMap).toBeNull();
	});

	it("реплики: часы необязательны, минуты больше 59, теги и голоса", () => {
		expect(file.cues).toEqual([
			{ id: "0", startMs: 1000, endMs: 3500, text: "Tonight's the night." },
			{
				id: "1",
				startMs: 4000,
				endMs: 6250,
				text: "- Who's there?\n- It's me.",
			},
			{ id: "2", startMs: 7000, endMs: 9000, text: "I'm Dexter & I'm fine." },
			{
				id: "3",
				startMs: 10_000,
				endMs: 12_000,
				text: "Dex, open up!",
				speakers: ["Deb"],
			},
			{
				id: "4",
				startMs: 13_000,
				endMs: 15_000,
				text: "- Open the door.\n- Coming!",
				speakers: ["Deb", "Dexter"],
			},
			{
				id: "5",
				startMs: 19_000,
				endMs: 21_000,
				text: "Blood never lies here.",
			},
			{
				id: "6",
				startMs: 3_598_000,
				endMs: 3_601_500,
				text: "Minute sixty.",
			},
			{ id: "7", startMs: 4_512_250, endMs: 4_514_000, text: "Late line." },
		]);
	});

	it("NOTE, STYLE, id блоков и нулевая длина в текст не попали", () => {
		const all = file.cues.map((c) => c.text).join("\n");
		expect(all).not.toMatch(/заметка|color|dlg|intro-4|Zero length/);
	});
});

describe("parseVtt: кривые файлы", () => {
	it("BOM и \\r\\n", () => {
		const text = [
			"﻿WEBVTT",
			"",
			"00:01.000 --> 00:02.000",
			"One",
			"",
			"00:03.000 --> 00:04.000",
			"Two",
			"",
		].join("\r\n");
		expect(parseVtt(text).cues.map((c) => c.text)).toEqual(["One", "Two"]);
	});

	it("без заголовка WEBVTT", () => {
		const { cues, lang } = parseVtt("00:01.000 --> 00:02.000\nHi\n");
		expect(cues).toEqual([{ id: "0", startMs: 1000, endMs: 2000, text: "Hi" }]);
		expect(lang).toBeNull();
	});

	it("X-TIMESTAMP-MAP читается, время не сдвигается", () => {
		const file = parseVtt(
			[
				"WEBVTT",
				"X-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000",
				"",
				"00:01.000 --> 00:02.000",
				"Hi",
			].join("\n"),
		);
		expect(file.timestampMap).toEqual({ mpegts: 900_000, localMs: 0 });
		expect(file.cues[0]).toMatchObject({ startMs: 1000, endMs: 2000 });
	});

	it("запятая в миллисекундах тоже принимается", () => {
		const { cues } = parseVtt("WEBVTT\n\n00:01,500 --> 00:02,000\nHi\n");
		expect(cues[0]).toMatchObject({ startMs: 1500, endMs: 2000 });
	});

	it("пустой файл и один заголовок — без реплик", () => {
		expect(parseVtt("").cues).toEqual([]);
		expect(parseVtt("WEBVTT\n").cues).toEqual([]);
	});

	it("блок REGION пропускается", () => {
		const { cues } = parseVtt(
			"WEBVTT\n\nREGION\nid:r1\nwidth:40%\n\n00:01.000 --> 00:02.000\nHi\n",
		);
		expect(cues.map((c) => c.text)).toEqual(["Hi"]);
	});
});
