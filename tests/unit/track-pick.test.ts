import { describe, expect, it } from "vitest";
import type { LangCode } from "../../src/core/languages";
import { type LangTrack, pickTrack } from "../../src/core/track-pick";

const tr = (
	lang: LangCode,
	kind: LangTrack<string>["kind"] = "human",
): LangTrack<string> => ({
	lang,
	kind,
	ref: `${lang}.${kind}`,
});
const pick = (
	tracks: LangTrack<string>[],
	speech: LangCode | null,
	learning: LangCode[],
	chosen: LangCode | null = null,
) => pickTrack({ tracks, speech, learning, chosen });

describe("pickTrack (Я2a): панель → звук среди изучаемых → люди → ASR", () => {
	it("язык звука среди изучаемых: его дорожка от людей", () => {
		const p = pick([tr("en"), tr("de", "asr"), tr("de")], "de", ["en", "de"]);
		expect(p).toMatchObject({
			track: "de.human",
			lang: "de",
			reason: "speech",
		});
	});

	it("на языке звука только автосубтитры — берёт их", () => {
		expect(pick([tr("en"), tr("de", "asr")], "de", ["de"]).track).toBe(
			"de.asr",
		);
	});

	it("CC (Я2b, Netflix) — после дорожки от людей, но раньше автосубтитров", () => {
		const both = [tr("de", "asr"), tr("de", "cc")];
		expect(pick(both, "de", ["de"]).track).toBe("de.cc");
		expect(pick([...both, tr("de")], "de", ["de"]).track).toBe("de.human");
	});

	it("звучит язык не из изучаемых — дорожки нет, даже если есть английская", () => {
		const p = pick([tr("en"), tr("de", "asr")], "de", ["en"]);
		expect(p).toMatchObject({ track: null, lang: null, reason: "not-mine" });
	});

	it("язык звука изучаемый, но дорожек на нём нет — no-tracks", () => {
		expect(pick([tr("de", "asr")], "en", ["en", "de"])).toMatchObject({
			track: null,
			reason: "no-tracks",
		});
	});

	it("звук неизвестен — первый изучаемый по каталогу, у которого есть дорожка", () => {
		const tracks = [tr("it"), tr("en"), tr("de")];
		expect(pick(tracks, null, ["en"])).toMatchObject({
			track: "en.human",
			reason: "guess",
		});
		expect(pick(tracks, null, ["it", "de"]).track).toBe("de.human");
		expect(pick(tracks, null, ["fr"])).toMatchObject({
			track: null,
			reason: "no-tracks",
		});
	});

	it("выбор в панели сильнее звука и изучаемых", () => {
		const p = pick([tr("en"), tr("de", "asr")], "en", ["en"], "de");
		expect(p).toMatchObject({ track: "de.asr", lang: "de", reason: "chosen" });
	});

	it("выбранного языка у видео нет — как «Авто»", () => {
		expect(pick([tr("en")], null, ["en"], "fr")).toMatchObject({
			track: "en.human",
			reason: "guess",
		});
	});

	it("options: языки дорожек, изучаемые сверху, без повторов", () => {
		const tracks = [
			tr("ru"),
			tr("en", "asr"),
			tr("de"),
			tr("de", "asr"),
			tr("en"),
		];
		expect(pick(tracks, null, ["en"]).options).toEqual(["en", "de", "ru"]);
		expect(pick(tracks, null, ["ru", "de"]).options).toEqual([
			"de",
			"ru",
			"en",
		]);
		expect(pick([], null, ["en"]).options).toEqual([]);
	});
});
