import { describe, expect, it } from "vitest";
import {
	ENGLISH_PREFS,
	json3Url,
	pickYoutubeTrack,
} from "../../src/adapters/platforms/youtube/tracks";

const t = (languageCode: string, kind?: string) => ({
	baseUrl: `https://www.youtube.com/api/timedtext?v=x&lang=${languageCode}`,
	languageCode,
	kind,
});

// Прежние случаи `pickEnglish` (до Я2a) при изучаемом одном английском — те же ответы.
const pickEnglish = (tracks: ReturnType<typeof t>[] | undefined) =>
	pickYoutubeTrack(tracks, null, ENGLISH_PREFS).track;

describe("pickYoutubeTrack: только английский — как прежний pickEnglish", () => {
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

describe("pickYoutubeTrack: другие языки (Я2a)", () => {
	it("коды площадки сводятся к языкам Words: de-DE, iw; чужие (bn) не участвуют", () => {
		const de = t("de-DE");
		const he = t("iw");
		const p = pickYoutubeTrack([t("bn"), he, de], "de", {
			learning: ["de", "he"],
			chosen: null,
		});
		expect(p.track).toBe(de);
		expect(p.options).toEqual(["de", "he"]);
		expect(
			pickYoutubeTrack([he], null, { learning: ["en"], chosen: "he" }).track,
		).toBe(he);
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
