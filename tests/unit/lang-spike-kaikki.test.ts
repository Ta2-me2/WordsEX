import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	bundleHas,
	createKaikkiStats,
	type SpikeEntry,
} from "../../tools/lang-spike/kaikki-summary";

const run = (langs: string[]) => {
	const stats = createKaikkiStats(langs);
	for (const line of readFileSync("tests/fixtures/kaikki-langs.jsonl", "utf8")
		.split("\n")
		.filter(Boolean))
		stats.add(JSON.parse(line) as SpikeEntry);
	return stats.finish();
};

describe("kaikki по языкам (спайк Я0b)", () => {
	it("считает статьи, леммы, формы, IPA и значения", () => {
		const { stats } = run(["de", "es", "fr"]);
		expect(stats.de).toEqual({
			entries: 5,
			lemmaEntries: 3,
			formEntries: 2,
			lemmas: 3,
			ipa: 1 / 3,
			glosses: 4,
			// häuser, hauses, ging; «ist gegangen» — многословная форма однословной леммы, шаблон и canonical — не формы.
			forms: 3,
			// haus — через «building»; gehen — нет: «Go» латиницей не русское слово.
			pivotRu: 1 / 3,
		});
		expect(stats.es?.lemmas).toBe(1);
		expect(stats.es?.pivotRu).toBe(1);
		expect(stats.fr?.pivotRu).toBe(0);
	});

	it("язык не из списка не считается", () => {
		const { stats } = run(["de"]);
		expect(Object.keys(stats)).toEqual(["de"]);
		expect(stats.de?.entries).toBe(5);
	});

	it("прототип: формы ведут к лемме, ударения из русских слов убраны", () => {
		const { bundles } = run(["de"]);
		const de = bundles.de;
		expect(de?.forms["häuser"]).toEqual(["haus"]);
		expect(de?.forms.ging).toEqual(["gehen"]);
		expect(de?.lemmas.haus?.senses.map((s) => s.gloss)).toEqual([
			"house",
			"building",
		]);
		expect(de?.lemmas.haus?.senses[0]?.ru).toEqual(["дом"]);
		expect(de?.lemmas.haus?.ipa).toBe("/haʊ̯s/");
	});

	it("поиск по прототипу без учёта регистра, ß и умлауты как есть", () => {
		const de = run(["de"]).bundles.de;
		if (!de) throw new Error("нет прототипа");
		expect(
			["Häuser", "HAUS", "Straße", "ging"].map((w) => bundleHas(de, w)),
		).toEqual([true, true, true, true]);
		expect(bundleHas(de, "Strasse")).toBe(false);
		expect(bundleHas(de, "Publikum")).toBe(false);
	});
});
