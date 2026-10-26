import { describe, expect, it } from "vitest";
import {
	json3Url,
	pickEnglish,
} from "../../src/adapters/platforms/youtube/tracks";

const t = (languageCode: string, kind?: string) => ({
	baseUrl: `https://www.youtube.com/api/timedtext?v=x&lang=${languageCode}`,
	languageCode,
	kind,
});

describe("pickEnglish", () => {
	it("берёт английскую дорожку от людей", () => {
		const human = t("en");
		expect(pickEnglish([t("ru"), human])).toBe(human);
	});

	it("принимает en-GB", () => {
		const gb = t("en-GB");
		expect(pickEnglish([gb])).toBe(gb);
	});

	it("нет дорожки от людей — берёт автосубтитры", () => {
		const asr = t("en", "asr");
		expect(pickEnglish([t("ru"), asr])).toBe(asr);
	});

	it("автосубтитры не на английском не берёт", () => {
		expect(pickEnglish([t("de", "asr")])).toBeNull();
	});

	it("предпочитает людей, даже если ASR идёт первой", () => {
		const human = t("en");
		expect(pickEnglish([t("en", "asr"), human])).toBe(human);
	});

	it("нет английского или нет списка → null", () => {
		expect(pickEnglish([t("de")])).toBeNull();
		expect(pickEnglish(undefined)).toBeNull();
	});
});

describe("json3Url", () => {
	it("добавляет fmt=json3 и pot", () => {
		const url = new URL(json3Url(t("en"), "TOKEN"));
		expect(url.searchParams.get("fmt")).toBe("json3");
		expect(url.searchParams.get("pot")).toBe("TOKEN");
		expect(url.searchParams.get("lang")).toBe("en");
	});

	it("без pot его в адресе нет", () => {
		expect(new URL(json3Url(t("en"), null)).searchParams.has("pot")).toBe(
			false,
		);
	});
});
