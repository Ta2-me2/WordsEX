import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { coverage, wordCounts } from "../../src/core/coverage";
import type { Cue } from "../../src/core/cues";
import {
	bundleHas,
	createKaikkiStats,
	type ProtoBundle,
	protoHas,
	protoHasRu,
	protoLemmas,
	type SpikeEntry,
} from "../../tools/lang-spike/kaikki-summary";

const bundles = () => {
	const stats = createKaikkiStats(["de", "fr", "it"]);
	for (const line of readFileSync("tests/fixtures/kaikki-langs.jsonl", "utf8")
		.split("\n")
		.filter(Boolean))
		stats.add(JSON.parse(line) as SpikeEntry);
	return stats.finish().bundles;
};
const cue = (text: string): Cue => ({ id: text, startMs: 0, endMs: 1, text });
const check = (
	bundle: ProtoBundle | undefined,
	lang: string,
	texts: string[],
) => {
	if (!bundle) throw new Error("нет прототипа");
	return coverage(wordCounts(texts.map(cue)), async (w) =>
		protoHas(bundle, w, lang),
	);
};

describe("покрытие не-английских реплик прототипом (спайк Я0b)", () => {
	it("немецкий: заглавные, умлауты, ß и формы находятся; числа не считаются", async () => {
		const result = await check(bundles().de, "de", [
			"Die Häuser an der Straße.",
			"Er ging 2019 nach Hause, HAUS!",
		]);
		expect(result.tokens).toBe(10);
		// häuser, straße, ging, haus — найдены; die, an, der, er, nach, hause — нет в фикстуре.
		expect(result.found).toBe(4);
		expect(result.missing.map(([w]) => w)).toContain("hause");
	});

	it("французский: элизия `l'homme` — одно слово токенайзера, прототип её отрезает", async () => {
		const bundle = bundles().fr;
		if (!bundle) throw new Error("нет прототипа");
		expect(bundleHas(bundle, "l'homme")).toBe(false);
		expect(protoHas(bundle, "L’homme", "fr")).toBe(true);
		expect(protoHas(bundle, "qu'hommes", "fr")).toBe(true);
		const result = await check(bundle, "fr", ["L'homme et les hommes"]);
		expect(result.missing.map(([w]) => w).sort()).toEqual(["et", "les"]);
	});

	it("элизию отрезаем только во французском и итальянском", () => {
		const de = bundles().de;
		if (!de) throw new Error("нет прототипа");
		expect(protoHas(de, "d'haus", "de")).toBe(false);
	});

	it("русское значение через английский находится и по форме", () => {
		const de = bundles().de;
		if (!de) throw new Error("нет прототипа");
		expect(protoLemmas(de, "Häuser", "de")).toEqual(["haus"]);
		expect(protoHasRu(de, "Häuser", "de")).toBe(true);
		// gehen есть, но русского у него нет: «Go» латиницей отсеян.
		expect(protoHas(de, "ging", "de")).toBe(true);
		expect(protoHasRu(de, "ging", "de")).toBe(false);
	});
});
