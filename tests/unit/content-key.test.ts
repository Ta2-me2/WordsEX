import { describe, expect, it } from "vitest";
import { contentKey } from "../../src/core/content-key";
import type { Cue } from "../../src/core/cues";
import { parseSubtitleFile } from "../../src/core/formats/parse";

const cue = (text: string, startMs = 0, endMs = 1000): Cue => ({
	id: "0",
	startMs,
	endMs,
	text,
});

describe("contentKey", () => {
	it("эталоны FNV-1a 64", () => {
		expect(contentKey([])).toBe("cbf29ce484222325");
		expect(contentKey([cue("a")])).toBe("af63dc4c8601ec8c");
	});

	it("время реплик в ключ не входит", () => {
		expect(contentKey([cue("Hello there.", 0, 1000)])).toBe(
			contentKey([cue("Hello there.", 5000, 9000)]),
		);
	});

	it("регистр, лишние пробелы и переносы не влияют", () => {
		expect(contentKey([cue("Hello   there.\nWho is it?")])).toBe(
			contentKey([cue("hello there. who is it?")]),
		);
	});

	it("пустые реплики пропускаются", () => {
		expect(contentKey([cue("a"), cue("  "), cue("b")])).toBe(
			contentKey([cue("a"), cue("b")]),
		);
	});

	it("другой текст — другой ключ", () => {
		expect(contentKey([cue("Hello there.")])).not.toBe(
			contentKey([cue("Hello there!")]),
		);
	});

	it("один диалог в VTT и в SRT даёт один ключ", () => {
		const vtt =
			"WEBVTT\n\n00:01.000 --> 00:02.000\nHello there.\n\n00:03.000 --> 00:04.000\nWho is it?\n";
		const srt =
			"1\n00:00:05,000 --> 00:00:06,000\n<i>Hello there.</i>\n\n2\n00:00:07,000 --> 00:00:08,000\nWho is it?\n";
		const a = parseSubtitleFile(vtt)?.cues ?? [];
		const b = parseSubtitleFile(srt)?.cues ?? [];
		expect(a).toHaveLength(2);
		expect(b).toHaveLength(2);
		expect(contentKey(a)).toBe(contentKey(b));
	});
});
