import { afterEach, describe, expect, it } from "vitest";
import { wordStatus } from "../../src/core/collection";
import { costLine, subtitlesText } from "../../src/core/episode-status";
import { loadUiLang, plural, t, uiLang } from "../../src/core/i18n";
import { costText } from "../../src/core/translation";

afterEach(() => {
	uiLang.value = "en";
});

describe("язык интерфейса", () => {
	it("по умолчанию английский, ru — русский", () => {
		expect(t("Save", "Сохранить")).toBe("Save");
		uiLang.value = "ru";
		expect(t("Save", "Сохранить")).toBe("Сохранить");
	});

	it("склонения: one/many и одна/несколько/много", () => {
		const n = (k: number) =>
			plural(k, ["line", "lines"], ["фраза", "фразы", "фраз"]);
		expect([n(1), n(2), n(5)]).toEqual(["line", "lines", "lines"]);
		uiLang.value = "ru";
		expect([n(1), n(3), n(11), n(21), n(25)]).toEqual([
			"фраза",
			"фразы",
			"фраз",
			"фраза",
			"фраз",
		]);
	});

	it("надписи панели по-английски", () => {
		expect(wordStatus({ sentDeck: "D" })).toBe("in Words");
		expect(costText({ tokens: 37_000, usd: 0.02 })).toBe(
			"≈ 37K tokens, ≈ $0.02",
		);
		expect(costText({ tokens: 40_000 })).toBe("≈ 40K tokens");
		expect(
			costLine({
				requests: 2,
				tokensIn: 1200,
				tokensOut: 300,
				costUsd: 0.0123,
			}),
		).toBe("2 requests: in 1,200, out 300 tokens, ≈ $0.0123");
		expect(
			subtitlesText({
				enabled: true,
				subtitles: {
					kind: "track",
					videoKey: "youtube:v",
					trackKey: "youtube:v:en",
					cues: 1,
				},
				translation: { kind: "checking" },
				translated: 0,
				fallback: 0,
			}),
		).toBe("1 line, en");
	});

	it("сохранённый язык и его смена на лету", async () => {
		let saved: unknown = "ru";
		let changed = () => {};
		loadUiLang({ get: async () => saved, set: async () => {} }, (cb) => {
			changed = cb;
		});
		await Promise.resolve();
		await Promise.resolve();
		expect(uiLang.value).toBe("ru");
		saved = "de";
		changed();
		await Promise.resolve();
		await Promise.resolve();
		expect(uiLang.value).toBe("en");
	});
});
