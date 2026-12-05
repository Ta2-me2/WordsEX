import { describe, expect, it } from "vitest";
import {
	baseLang,
	summarizeYoutube,
	type YtResponse,
} from "../../tools/lang-spike/youtube-summary";

// Ответы — по образцу настоящих (Я0a): только поля, которые читает сводка.
const response = (
	captions: { languageCode: string; kind?: string }[],
	audio: { id: string; displayName?: string; audioIsDefault?: boolean }[] = [],
	extra: Partial<YtResponse["videoDetails"]> = {},
): YtResponse => ({
	videoDetails: { videoId: "abc", ...extra },
	captions: { playerCaptionsTracklistRenderer: { captionTracks: captions } },
	// Каждая озвучка приходит несколькими форматами: сводка их не дублирует.
	streamingData: {
		adaptiveFormats: [
			{},
			...audio.flatMap((track) => [
				{ audioTrack: track },
				{ audioTrack: track },
			]),
		],
	},
});

describe("язык звука YouTube (спайк Я0)", () => {
	it("одна ASR-дорожка — язык звука, люди на том же языке находятся", () => {
		const s = summarizeYoutube(
			response([
				{ languageCode: "de-DE" },
				{ languageCode: "de", kind: "asr" },
				{ languageCode: "es" },
			]),
		);
		expect(s.speech).toBe("de");
		expect(s.speechBy).toBe("asr");
		expect(s.human).toEqual(["de", "es"]);
		expect(s.humanOnSpeech).toBe(true);
	});

	it("автодубляж: звучит озвучка «по умолчанию», оригинал — по «original» и .4 (Я2a, п. 264)", () => {
		const s = summarizeYoutube(
			response(
				[{ languageCode: "de", kind: "asr" }],
				[
					{ id: "en-US.10", displayName: "English (US)", audioIsDefault: true },
					{ id: "de-DE.4", displayName: "German (DE) original" },
				],
			),
		);
		expect(s.speech).toBe("en");
		expect(s.speechBy).toBe("default-audio");
		expect(s.original).toBe("de");
		expect(s.audio.map((a) => [a.id, a.role, a.isDefault])).toEqual([
			["en-US.10", "auto-dubbed", true],
			["de-DE.4", "original", false],
		]);
		expect(s.humanOnSpeech).toBe(false);
	});

	it("профессиональный дубляж — .3, оригинал опознаётся и без «original» в имени", () => {
		const s = summarizeYoutube(
			response(
				[{ languageCode: "en", kind: "asr" }],
				[
					{ id: "de.3", displayName: "German" },
					{ id: "en.4", displayName: "English", audioIsDefault: true },
				],
			),
		);
		expect(s.audio[0]?.role).toBe("dubbed");
		expect(s.speech).toBe("en");
		expect(s.speechBy).toBe("default-audio");
		expect(s.original).toBe("en");
	});

	it("нет ASR и одной озвучки — язык звука не узнать", () => {
		const s = summarizeYoutube(
			response([{ languageCode: "en" }, { languageCode: "it" }]),
		);
		expect(s.speech).toBeNull();
		expect(s.speechBy).toBeNull();
		expect(s.humanOnSpeech).toBe(false);
	});

	it("две ASR-дорожки без озвучек — не гадаем", () => {
		const s = summarizeYoutube(
			response([
				{ languageCode: "en-US", kind: "asr" },
				{ languageCode: "de", kind: "asr" },
			]),
		);
		expect(s.asr).toEqual(["en", "de"]);
		expect(s.speech).toBeNull();
	});

	it("эфир помечается", () => {
		expect(summarizeYoutube(response([], [], { isLive: true })).live).toBe(
			true,
		);
	});

	it("коды приводятся к кодам Words", () => {
		expect(["de-DE", "zh-Hans", "iw", "no", "pt-BR"].map(baseLang)).toEqual([
			"de",
			"zh",
			"he",
			"nb",
			"pt",
		]);
	});
});
