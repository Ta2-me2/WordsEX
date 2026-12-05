import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	audioLang,
	carryOver,
	fileMatches,
	findSame,
	keepOnReset,
	originalLang,
	pickNetflixTrack,
	type TextTrack,
} from "../../src/adapters/platforms/netflix/tracks";
import type { LangCode } from "../../src/core/languages";
import type { LangPrefs } from "../../src/core/track-pick";
import { coversVideo } from "../../src/core/video";

const tracks: TextTrack[] = JSON.parse(
	readFileSync(resolve("tests/fixtures/netflix-text-tracks.json"), "utf8"),
);
const en = (rawTrackType: string, extra: Partial<TextTrack> = {}) => ({
	trackId: `${rawTrackType}-${JSON.stringify(extra)}`,
	bcp47: "en",
	rawTrackType,
	isNoneTrack: false,
	isForcedNarrative: false,
	...extra,
});

const EN = { learning: ["en"], chosen: null } as const;
const pick = (
	list: TextTrack[],
	speech: LangCode | null = null,
	prefs: LangPrefs = EN,
) => pickNetflixTrack(list, speech, prefs);

describe("pickNetflixTrack: английский как раньше", () => {
	it("на списке серии — английская без CC", () => {
		expect(pick(tracks).track).toMatchObject({
			trackId: "T:2:0;1;en;0;0;3;0;",
			rawTrackType: "SUBTITLES",
		});
	});

	it("без английской без CC — английская CC", () => {
		const noSubs = tracks.filter(
			(t) => !(t.bcp47 === "en" && t.rawTrackType === "SUBTITLES"),
		);
		expect(pick(noSubs).track?.rawTrackType).toBe("CLOSEDCAPTIONS");
	});

	it("forced, «выкл.» и картинки не берёт; нет английской — null", () => {
		expect(
			pick([
				en("SUBTITLES", { isForcedNarrative: true }),
				en("SUBTITLES", { isImageBased: true }),
				en("SUBTITLES", { isNoneTrack: true }),
			]).track,
		).toBeNull();
		expect(
			pick(tracks.filter((t) => !/^en/.test(t.bcp47 ?? ""))).track,
		).toBeNull();
		expect(pick([en("SUBTITLES", { bcp47: "en-GB" })]).track?.bcp47).toBe(
			"en-GB",
		);
	});

	it("озвучка английская — то же, что без неё", () => {
		expect(pick(tracks, "en")).toMatchObject({
			lang: "en",
			reason: "speech",
			track: { trackId: "T:2:0;1;en;0;0;3;0;" },
		});
	});
});

describe("pickNetflixTrack: язык озвучки (Я2b)", () => {
	const de = { learning: ["en", "de"], chosen: null } as const;
	const list = [
		en("SUBTITLES"),
		en("CLOSEDCAPTIONS"),
		en("CLOSEDCAPTIONS", { bcp47: "de", trackId: "de-cc" }),
		en("SUBTITLES", { bcp47: "es-ES", trackId: "es" }),
	];

	it("звучит немецкий, он изучаемый — немецкие CC (без CC у оригинала часто нет)", () => {
		expect(pick(list, "de", de)).toMatchObject({
			lang: "de",
			reason: "speech",
			track: { trackId: "de-cc" },
		});
	});

	it("звучит немецкий, а изучаем только английский — дорожки нет", () => {
		expect(pick(list, "de")).toMatchObject({ track: null, reason: "not-mine" });
	});

	it("выбор в панели сильнее озвучки; варианты — изучаемые сверху", () => {
		const r = pick(list, "de", { learning: ["en", "de"], chosen: "es" });
		expect(r).toMatchObject({ lang: "es", reason: "chosen" });
		expect(r.options).toEqual(["de", "en", "es"]);
	});

	it("на настоящем списке серии варианты — языки Words без forced", () => {
		const { options } = pick(tracks);
		expect(options[0]).toBe("en");
		expect(new Set(options).size).toBe(options.length);
	});
});

describe("язык озвучки", () => {
	it("audioLang — базовый код из Words; нет или чужой — null", () => {
		expect(audioLang({ bcp47: "es-ES" })).toBe("es");
		expect(audioLang({ bcp47: "zxx" })).toBeNull();
		expect(audioLang(null)).toBeNull();
	});

	it("originalLang — `isNative`, не тифлокомментарий", () => {
		expect(
			originalLang([
				{ bcp47: "en", isNative: false },
				{ bcp47: "de", isNative: true, trackType: "ASSISTIVE" },
				{ bcp47: "de", isNative: true, trackType: "PRIMARY" },
			]),
		).toBe("de");
		expect(originalLang([{ bcp47: "en" }])).toBeNull();
		expect(originalLang(undefined)).toBeNull();
	});
});

describe("fileMatches", () => {
	const subs = en("SUBTITLES");
	const cc = en("CLOSEDCAPTIONS");
	it.each([
		[subs, "en", "SUBTITLES", true],
		[subs, "en", null, true],
		[subs, "en", "CC", false],
		[cc, "en", "CC", true],
		[cc, "en", "SUBTITLES", false],
		[subs, "ja", "SUBTITLES", false],
		[subs, "en-US", "SUBTITLES", true],
		[en("CLOSEDCAPTIONS", { bcp47: "de" }), "de-DE", "CC", true],
		[en("SUBTITLES", { bcp47: "de" }), "en", "SUBTITLES", false],
	] as const)("%#", (track, lang, textType, ok) => {
		expect(fileMatches(track, { lang, textType })).toBe(ok);
	});
});

describe("findSame", () => {
	const track = (over: Partial<TextTrack>): TextTrack => ({
		trackId: "x",
		bcp47: "en",
		rawTrackType: "SUBTITLES",
		isNoneTrack: false,
		isForcedNarrative: false,
		...over,
	});
	const list = [
		track({ trackId: "off-2", bcp47: null, isNoneTrack: true }),
		track({ trackId: "en-2" }),
		track({ trackId: "cc-2", rawTrackType: "CLOSEDCAPTIONS" }),
	];

	it("та же серия — по trackId", () => {
		expect(findSame(list, track({ trackId: "cc-2" }))?.trackId).toBe("cc-2");
	});

	it("другая серия — по языку и типу, «выкл.» — по isNoneTrack", () => {
		expect(
			findSame(list, track({ trackId: "cc-1", rawTrackType: "CLOSEDCAPTIONS" }))
				?.trackId,
		).toBe("cc-2");
		expect(
			findSame(
				list,
				track({ trackId: "off-1", bcp47: null, isNoneTrack: true }),
			)?.trackId,
		).toBe("off-2");
		expect(findSame(list, track({ trackId: "ja-1", bcp47: "ja" }))).toBeNull();
	});
});

describe("carryOver", () => {
	const f = (ttml: string, at: number) => ({ ttml, at });

	it("файлы следующей серии, скачанные до смены адреса, переходят к ней", () => {
		const files = [f("e2-en", 1), f("e2-cc", 2), f("e3-en", 50)];
		expect(carryOver(files, 10)).toEqual([f("e3-en", 50)]);
	});

	it("повтор файла прошлой серии (возврат дорожки при выкл) не переходит", () => {
		const files = [
			f("e2-en", 1),
			f("e2-cc", 2),
			f("e2-cc", 30),
			f("e3-en", 50),
		];
		expect(carryOver(files, 10)).toEqual([f("e3-en", 50)]);
	});

	it("дорожка прошлой серии не уходила — переносить нечего", () => {
		expect(carryOver([f("e2-en", 1)], null)).toEqual([]);
	});
});

describe("keepOnReset — что из пойманного переходит к новому адресу", () => {
	const f = (ttml: string, at: number, watch: string | null) => ({
		ttml,
		at,
		watch,
	});

	it("ушли в каталог — ничего", () => {
		expect(keepOnReset([f("a", 1, "1")], "1", null, 0)).toEqual([]);
	});

	it("из каталога в серию: трейлеры каталога выбрасываются, файлы нового адреса остаются", () => {
		const trailer = f("trailer", 1, null);
		const own = f("episode", 2, "81946369");
		expect(keepOnReset([trailer, own], null, "81946369", null)).toEqual([own]);
	});

	it("первая загрузка: всё пойманное на этом адресе", () => {
		const a = f("a", 1, "1");
		expect(keepOnReset([a], null, "1", null)).toEqual([a]);
	});

	it("автопереход: файл следующей серии, пойманный на прошлой, переходит", () => {
		const old = f("ep1", 1, "1");
		const next = f("ep2", 5, "1");
		expect(keepOnReset([old, next], "1", "2", 3)).toEqual([next]);
	});
});

describe("coversVideo — субтитры трейлера не выдать за серию", () => {
	it.each([
		[120_000, 1_680_000, false],
		[1_600_000, 1_680_000, true],
		[840_000, 1_680_000, true],
		[15_000, 20_000, true],
		[1_000, 0, true],
	])("конец %i мс, видео %i мс → %s", (end, duration, ok) => {
		expect(coversVideo(end, duration)).toBe(ok);
	});
});
