import { describe, expect, it } from "vitest";
import {
	allPairs,
	chromeCode,
	type DetectorSample,
	detectorStats,
	type PairResult,
	summarizeMatrix,
	WORDS_LANGS,
} from "../../tools/lang-spike/chrome-summary";

// Матрица как у Chrome 157 и Dia (Я0a): всё с ka и kk недоступно, остальное качается.
const matrix = (): PairResult[] =>
	allPairs().map(([source, target]) => ({
		source,
		target,
		availability:
			source === "ka" || source === "kk" || target === "ka" || target === "kk"
				? "unavailable"
				: "downloadable",
	}));

describe("матрица Chrome Translator (спайк Я0)", () => {
	it("31 язык Words — 930 пар без диагонали", () => {
		expect(WORDS_LANGS).toHaveLength(31);
		expect(allPairs()).toHaveLength(930);
		expect(allPairs().some(([s, t]) => s === t)).toBe(false);
	});

	it("недоступные языки находятся, прочих недоступных пар нет", () => {
		const s = summarizeMatrix(matrix());
		expect(s.total).toBe(930);
		expect(s.counts).toEqual({ downloadable: 812, unavailable: 118 });
		expect(s.deadLangs).toEqual(["ka", "kk"]);
		expect(s.otherUnavailable).toEqual([]);
		expect(s.asymmetric).toEqual([]);
	});

	it("одиночная недоступная пара и асимметрия видны", () => {
		const results = matrix().map((r) =>
			r.source === "de" && r.target === "ja"
				? { ...r, availability: "unavailable" }
				: r,
		);
		const s = summarizeMatrix(results);
		expect(s.deadLangs).toEqual(["ka", "kk"]);
		expect(s.otherUnavailable).toEqual(["de>ja"]);
		expect(s.asymmetric).toEqual(["de<>ja"]);
	});

	it("норвежский уходит в Chrome кодом no", () => {
		expect(chromeCode("nb")).toBe("no");
		expect(chromeCode("de")).toBe("de");
	});
});

describe("точность LanguageDetector (спайк Я0)", () => {
	const sample = (
		expected: string,
		detected: string,
		confidence: number,
		words: number,
	): DetectorSample => ({ expected, detected, confidence, words });

	it("корзины по длине, неуверенный ответ — «не знаю», уверенная ошибка — отдельно", () => {
		const [short, middle, long] = detectorStats(
			[
				sample("de", "de", 0.9, 2),
				sample("de", "nl", 0.8, 3),
				sample("de", "de", 0.3, 1),
				sample("es", "es", 0.95, 5),
				sample("es", "und", 0.99, 6),
				sample("nb", "no", 0.9, 10),
				sample("fr", "fr-FR", 0.9, 12),
			],
			0.5,
		);
		expect(short).toEqual({
			name: "1–3 слова",
			n: 3,
			right: 1 / 3,
			unsure: 1 / 3,
			wrong: 1 / 3,
		});
		expect(middle).toMatchObject({ n: 2, right: 0.5, unsure: 0.5, wrong: 0 });
		// `no` — это `nb` Words, `fr-FR` — `fr`.
		expect(long).toMatchObject({ n: 2, right: 1, unsure: 0, wrong: 0 });
	});

	it("пустая корзина — нули, не NaN", () => {
		expect(detectorStats([], 0.5)[0]).toEqual({
			name: "1–3 слова",
			n: 0,
			right: 0,
			unsure: 0,
			wrong: 0,
		});
	});
});
