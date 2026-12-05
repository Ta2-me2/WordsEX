import { describe, expect, it } from "vitest";
import {
	captionsOf,
	type PlayerResponse,
} from "../../src/adapters/platforms/youtube/captions";

const track = (languageCode: string, kind?: string) => ({
	baseUrl: "/api/timedtext",
	languageCode,
	...(kind && { kind }),
});
const asr = (lang: string) => track(lang, "asr");
const response = (
	captionTracks: ReturnType<typeof track>[] | undefined,
	details: object = {},
): PlayerResponse => ({
	videoDetails: { videoId: "abc", title: "Title", ...details },
	captions: {
		playerCaptionsTracklistRenderer: {
			...(captionTracks && { captionTracks }),
		},
	},
});

describe("captionsOf", () => {
	it("данных нет или они чужого видео — ждать", () => {
		expect(captionsOf(undefined, "abc")).toBeNull();
		expect(captionsOf({}, "abc")).toBeNull();
		expect(captionsOf(response([track("en")]), "other")).toBeNull();
	});

	it("дорожка от людей важнее автосубтитров", () => {
		expect(captionsOf(response([asr("en"), track("en-GB")]), "abc")?.kind).toBe(
			"human",
		);
		expect(captionsOf(response([track("de"), asr("en")]), "abc")?.kind).toBe(
			"asr",
		);
	});

	it("английской дорожки нет — kind null", () => {
		expect(captionsOf(response([track("de")]), "abc")?.kind).toBeNull();
		expect(captionsOf(response([]), "abc")?.kind).toBeNull();
		expect(captionsOf(response(undefined), "abc")?.kind).toBeNull();
	});

	it("эфир и анонс — kind null, запись эфира — нет", () => {
		const kind = (details: object) =>
			captionsOf(response([track("en")], details), "abc")?.kind;
		expect(kind({ isLive: true })).toBeNull();
		expect(kind({ isUpcoming: true })).toBeNull();
		expect(kind({ isLiveContent: true })).toBe("human");
	});

	it("язык речи — единственная ASR; ASR на двух языках — не знаем (п. 263)", () => {
		const lang = (tracks: ReturnType<typeof track>[]) =>
			captionsOf(response(tracks), "abc")?.speechLang;
		expect(lang([track("en"), asr("ko")])).toBe("ko");
		expect(lang([asr("en"), asr("en-US")])).toBe("en");
		expect(lang([asr("ko"), asr("en-US")])).toBeUndefined();
		expect(captionsOf(response([track("en")]), "abc")).not.toHaveProperty(
			"speechLang",
		);
	});

	it("звучит не изучаемый язык — дорожки нет, хоть английская и есть (Я2a, п. 262)", () => {
		expect(captionsOf(response([track("en"), asr("ko")]), "abc")).toMatchObject(
			{
				kind: null,
				speechLang: "ko",
				reason: "not-mine",
				options: ["en", "ko"],
			},
		);
	});

	it("язык дорожки и выбор в панели", () => {
		const de = { learning: ["en" as const], chosen: "de" as const };
		expect(
			captionsOf(response([track("en"), track("de")]), "abc", null, de),
		).toMatchObject({ kind: "human", lang: "de", reason: "chosen" });
		expect(captionsOf(response([track("en")]), "abc")?.lang).toBe("en");
		expect(captionsOf(response([track("de")]), "abc")).not.toHaveProperty(
			"lang",
		);
	});

	it("название без пробелов по краям; нет — пустое", () => {
		const title = (t: string | undefined) =>
			captionsOf(response([], { title: t }), "abc")?.title;
		expect(title("  A clip ")).toBe("A clip");
		expect(title(undefined)).toBe("");
	});

	it("длина — из lengthSeconds; нет или мусор — 0", () => {
		const ms = (lengthSeconds?: string) =>
			captionsOf(response([], { lengthSeconds }), "abc")?.durationMs;
		expect(ms("20")).toBe(20_000);
		expect(ms(undefined)).toBe(0);
		expect(ms("0")).toBe(0);
		expect(ms("x")).toBe(0);
	});
});
