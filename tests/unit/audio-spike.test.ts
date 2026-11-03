import { strFromU8, unzipSync } from "fflate";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import {
	appendRun,
	type SpikeRun,
	spikePack,
} from "../../src/adapters/audio/spike";
import { manifestSchema } from "../../src/adapters/words/wordspack-schema";
import { createWordspackSink } from "../../src/adapters/words/wordspack-writer";

const run = (at: number, codec: "m4a" | "wav" = "m4a"): SpikeRun => ({
	at,
	gesture: "test",
	source: "tone",
	host: "",
	ok: true,
	seconds: 4,
	codec,
});

describe("appendRun", () => {
	it("двенадцать запусков — десять, новый первый", () => {
		let runs: SpikeRun[] = [];
		for (let i = 1; i <= 12; i++) runs = appendRun(runs, run(i));
		expect(runs).toHaveLength(10);
		expect(runs[0]?.at).toBe(12);
		expect(runs[9]?.at).toBe(3);
	});
});

describe("spikePack", () => {
	for (const codec of ["m4a", "wav"] as const) {
		it(`пакет с клипом ${codec} проходит схему`, () => {
			let n = 0;
			const sink = createWordspackSink({
				version: "0.0.0",
				now: () => Date.UTC(2026, 10, 3, 10, 0, 0),
				newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
			});
			const bytes = Uint8Array.of(1, 2, 3, 4, 5);
			const file = sink.write(
				spikePack(run(Date.UTC(2026, 10, 3, 9, 30, 0, 456), codec), bytes),
			);
			const files = unzipSync(file.bytes);
			const json = files["words.json"];
			if (!json) throw new Error("нет words.json");
			const manifest = v.parse(manifestSchema, JSON.parse(strFromU8(json)));
			expect(manifest.entries).toHaveLength(1);
			const entry = manifest.entries[0];
			expect(entry?.kind).toBe("phrase");
			expect(entry?.term).toMatch(/^Words EX: проверка звука 20/);
			expect(entry?.audio?.file).toMatch(
				new RegExp(`^Media/[0-9a-f-]{36}\\.${codec}$`),
			);
			expect(entry?.audio?.seconds).toBe(4);
			expect(entry?.source?.url).toBeUndefined();
			expect(manifest.decks.map((d) => d.name)).toContain(
				"Words EX · проверка звука · на слух",
			);
			expect(files[entry?.audio?.file ?? ""]).toEqual(bytes);
		});
	}
});
