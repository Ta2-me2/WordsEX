import { strFromU8, unzipSync } from "fflate";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import {
	appendClip,
	collectPlan,
	PROTO_CLIPS,
	type ProtoClip,
	protoPack,
} from "../../src/adapters/audio/proto";
import { manifestSchema } from "../../src/adapters/words/wordspack-schema";
import { createWordspackSink } from "../../src/adapters/words/wordspack-writer";
import type { PeekRow } from "../../src/core/diary";

const clip = (at: number, patch: Partial<ProtoClip> = {}): ProtoClip => ({
	videoKey: "youtube:x",
	cueId: `c${at}`,
	text: `Phrase ${at}`,
	startMs: at * 1000,
	endMs: at * 1000 + 2000,
	at,
	ok: true,
	seconds: 2.5,
	codec: "m4a",
	clip: btoa("clip-bytes"),
	...patch,
});

describe("appendClip", () => {
	it("сорок пять клипов — сорок, новый первый", () => {
		let clips: ProtoClip[] = [];
		for (let i = 1; i <= 45; i++) clips = appendClip(clips, clip(i));
		expect(clips).toHaveLength(PROTO_CLIPS);
		expect(clips[0]?.at).toBe(45);
		expect(clips.at(-1)?.at).toBe(6);
	});
});

describe("protoPack", () => {
	it("пакет проходит схему, в нём только удачные клипы", () => {
		let n = 0;
		const sink = createWordspackSink({
			version: "0.0.0",
			now: () => Date.UTC(2026, 10, 3, 10, 0, 0),
			newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
		});
		const file = sink.write(
			protoPack([
				clip(1),
				clip(2, { ok: false, clip: undefined, error: "нет" }),
				clip(3),
			]),
		);
		const files = unzipSync(file.bytes);
		const json = files["words.json"];
		if (!json) throw new Error("нет words.json");
		const manifest = v.parse(manifestSchema, JSON.parse(strFromU8(json)));
		expect(manifest.entries).toHaveLength(2);
		for (const entry of manifest.entries) {
			expect(entry.kind).toBe("phrase");
			expect(entry.term).toMatch(/^Phrase /);
			expect(entry.audio?.file).toMatch(/^Media\/[0-9a-f-]{36}\.m4a$/);
		}
		expect(manifest.decks.map((d) => d.name)).toContain(
			"Words EX · прототип звука · на слух",
		);
	});
});

const peek = (startMs: number, patch: Partial<PeekRow> = {}): PeekRow => ({
	key: `v:${startMs}`,
	videoKey: "v",
	cueId: `c${startMs}`,
	trackKey: "t",
	text: "Some phrase",
	startMs,
	endMs: startMs + 2000,
	count: 1,
	firstAt: 1,
	lastAt: 1,
	selected: true,
	...patch,
});

describe("collectPlan", () => {
	it("снятые и пустые фразы выкинуты, порядок по времени", () => {
		const plan = collectPlan([
			peek(7000),
			peek(4000, { selected: false }),
			peek(1000),
			peek(10_000, { text: "  " }),
		]);
		expect(plan.map((s) => s.startMs)).toEqual([1000, 7000]);
	});

	it("перемотка раньше клипа на 500 мс, до конца клипа и запаса", () => {
		const [step] = collectPlan([peek(5000)]);
		expect(step?.seekMs).toBe(4250);
		expect(step?.untilMs).toBe(7400);
	});

	it("перемотка не уходит ниже нуля", () => {
		const [step] = collectPlan([peek(300, { endMs: 900 })]);
		expect(step?.seekMs).toBe(0);
		expect(step?.untilMs).toBe(1300);
	});
});
