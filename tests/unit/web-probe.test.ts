import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	chooseMainFrame,
	fetchProbe,
	isMediaNoise,
	isPlaylistUrl,
	isSameCaption,
	isSubtitleUrl,
	pickMainVideo,
	playlistInfo,
	sniffFormat,
	type VideoInfo,
} from "../../src/adapters/platforms/web/probe";

const fixture = (name: string) =>
	readFileSync(resolve("tests/fixtures", name), "utf8");

const video = (over: Partial<VideoInfo> = {}): VideoInfo => ({
	width: 960,
	height: 540,
	durationSec: 3183,
	live: false,
	src: "blob:x",
	paused: true,
	visible: true,
	...over,
});

describe("isSubtitleUrl", () => {
	it.each([
		"https://kalarona.org/subtitles/en_344458.vtt",
		"https://x.test/a.SRT?token=1",
		"https://x.test/a.ass",
		"https://x.test/a.ssa",
		"https://x.test/a.ttml",
		"https://x.test/a.dfxp",
		"https://x.test/api/sub?id=1&format=vtt",
		// Wyzie Subs у плеера vidfast.vc (myflixerz): файл дорожки без расширения (п. 226).
		"https://vidfast.vc/wyzie/7LTTmSswwE1PehX7TKuOFt2YHNYmO451CefIlUDuz_hpFPrw",
	])("да: %s", (url) => expect(isSubtitleUrl(url)).toBe(true));

	it.each([
		"https://x.test/a.m3u8",
		"https://x.test/a.ts",
		"https://x.test/a.mp4",
		"https://vtt.example.com/app.js",
		"https://x.test/subtitles/",
		// Список дорожек Wyzie — не файл.
		"https://vidfast.vc/wyzie?id=tt0773262&season=8&episode=12",
		"not a url",
	])("нет: %s", (url) => expect(isSubtitleUrl(url)).toBe(false));
});

describe("isPlaylistUrl и isMediaNoise", () => {
	it("плейлисты", () => {
		expect(isPlaylistUrl("https://x.test/a.m3u8?x=1")).toBe(true);
		expect(isPlaylistUrl("https://x.test/a.mpd")).toBe(true);
		expect(isPlaylistUrl("https://x.test/a.vtt")).toBe(false);
	});
	it("шум", () => {
		expect(isMediaNoise("https://x.test/seg-1.ts")).toBe(true);
		expect(isMediaNoise("https://x.test/chunk.m4s")).toBe(true);
		expect(isMediaNoise("https://x.test/app.js")).toBe(true);
		expect(isMediaNoise("https://x.test/en.vtt")).toBe(false);
	});
});

describe("sniffFormat", () => {
	it("WebVTT с BOM", () => {
		expect(sniffFormat("﻿WEBVTT\n\n00:01.000 --> 00:02.000\nHi")).toBe("vtt");
	});
	it("SRT с \\r\\n", () => {
		expect(sniffFormat("1\r\n00:00:01,000 --> 00:00:02,000\r\nHi\r\n")).toBe(
			"srt",
		);
	});
	it("ASS", () => {
		expect(sniffFormat("[Script Info]\nTitle: x\n")).toBe("ass");
		expect(
			sniffFormat("Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Hi"),
		).toBe("ass");
	});
	it("TTML Netflix", () => {
		expect(sniffFormat(fixture("netflix-cc.ttml").slice(0, 300))).toBe("ttml");
	});
	it("JSON по тексту и по типу", () => {
		expect(sniffFormat('{"cc":{}}')).toBe("json");
		expect(sniffFormat("  [1,2]")).toBe("json");
		expect(sniffFormat("abc", "application/json")).toBe("json");
	});
	it("плейлисты", () => {
		expect(sniffFormat("#EXTM3U\n#EXT-X-VERSION:3")).toBe("m3u8");
		expect(sniffFormat('<?xml version="1.0"?>\n<MPD type="static">')).toBe(
			"mpd",
		);
	});
	it("мусор", () => {
		expect(sniffFormat("hello world")).toBe("unknown");
	});
});

describe("playlistInfo", () => {
	it("master m3u8: две дорожки субтитров и звук", () => {
		const info = playlistInfo(
			[
				"#EXTM3U",
				'#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English Full",LANGUAGE="en",URI="subs/en.m3u8"',
				'#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English SDH",LANGUAGE="en",URI="subs/en-sdh.m3u8"',
				'#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",URI="aud/en.m3u8"',
				'#EXT-X-STREAM-INF:BANDWIDTH=800000,SUBTITLES="subs",AUDIO="aud"',
				"video/index.m3u8",
			].join("\n"),
		);
		expect(info.subtitles).toEqual([
			{ name: "English Full", language: "en", uri: "subs/en.m3u8" },
			{ name: "English SDH", language: "en", uri: "subs/en-sdh.m3u8" },
		]);
		expect(info.audio).toEqual([{ name: "English", language: "en" }]);
	});
	it("медиаплейлист субтитров из кусков vtt", () => {
		const info = playlistInfo(
			"#EXTM3U\n#EXTINF:10,\nseg-1.vtt?t=1\n#EXTINF:10,\nseg-2.vtt?t=1\n#EXTINF:10,\nseg-3.vtt?t=1\n#EXT-X-ENDLIST\n",
		);
		expect(info.segments).toBe(3);
		expect(info.segmentExt).toBe("vtt");
	});
	it("медиаплейлист видео: куски ts", () => {
		const info = playlistInfo("#EXTM3U\n#EXTINF:6,\na.ts\n#EXTINF:6,\nb.ts\n");
		expect(info).toMatchObject({
			segments: 2,
			segmentExt: "ts",
			subtitles: [],
		});
	});
	it("m3u8 только со звуком", () => {
		const info = playlistInfo(
			'#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,NAME="English",LANGUAGE="en"\n',
		);
		expect(info.subtitles).toEqual([]);
		expect(info.audio).toHaveLength(1);
	});
	it("MPD: текст и звук", () => {
		const info = playlistInfo(
			[
				'<MPD type="static"><Period>',
				'<AdaptationSet contentType="text" lang="en" label="English Full"><Representation id="t" mimeType="text/vtt"/></AdaptationSet>',
				'<AdaptationSet lang="en"><Representation id="a" mimeType="audio/mp4"/></AdaptationSet>',
				"</Period></MPD>",
			].join("\n"),
		);
		expect(info.subtitles).toEqual([
			{ name: "English Full", language: "en", uri: "" },
		]);
		expect(info.audio).toEqual([{ name: "", language: "en" }]);
		expect(info.segments).toBe(0);
	});
});

describe("pickMainVideo", () => {
	it("главное против рекламы", () => {
		expect(
			pickMainVideo([
				video({ width: 320, height: 180, durationSec: 2 }),
				video(),
			]),
		).toBe(1);
	});
	it("невидимое, без длительности, прямой эфир", () => {
		expect(pickMainVideo([video({ visible: false })])).toBe(-1);
		expect(pickMainVideo([video({ durationSec: null })])).toBe(-1);
		expect(pickMainVideo([video({ durationSec: null, live: true })])).toBe(0);
	});
	it("пусто и равные площади", () => {
		expect(pickMainVideo([])).toBe(-1);
		expect(pickMainVideo([video(), video()])).toBe(0);
	});
});

describe("chooseMainFrame", () => {
	it("кадр плеера, а не верх без видео", () => {
		expect(
			chooseMainFrame([
				{ frameId: 0, main: -1, videos: [] },
				{ frameId: 7, main: 0, videos: [video()] },
			]),
		).toBe(7);
	});
	it("ни у кого нет главного", () => {
		expect(chooseMainFrame([{ frameId: 0, main: -1, videos: [] }])).toBeNull();
	});
});

describe("fetchProbe", () => {
	it("VTT с BOM и \\r\\n", async () => {
		const body = fixture("web-en.vtt");
		const result = await fetchProbe(
			async () =>
				new Response(body, { headers: { "content-type": "text/vtt" } }),
		);
		expect(result.ok).toBe(true);
		expect(result.format).toBe("vtt");
		expect(result.head.startsWith("WEBVTT\n")).toBe(true);
		expect(result.bytes).toBe(new TextEncoder().encode(body).length);
		expect(result.contentType).toBe("text/vtt");
	});
	it("404", async () => {
		const result = await fetchProbe(
			async () => new Response("no", { status: 404 }),
		);
		expect(result).toMatchObject({ ok: false, status: 404 });
	});
	it("исключение", async () => {
		const result = await fetchProbe(async () => {
			throw new TypeError("Failed to fetch");
		});
		expect(result.status).toBe(0);
		expect(result.ok).toBe(false);
		expect(result.error).toContain("Failed to fetch");
	});
	it("m3u8 — с разбором плейлиста", async () => {
		const result = await fetchProbe(
			async () =>
				new Response(
					'#EXTM3U\n#EXT-X-MEDIA:TYPE=SUBTITLES,NAME="English",LANGUAGE="en",URI="s.m3u8"\n',
				),
		);
		expect(result.format).toBe("m3u8");
		expect(result.playlist?.subtitles.length).toBeGreaterThan(0);
	});
});

describe("isSameCaption", () => {
	const a = [{ path: "div", text: "Hello" }];
	it("одинаковые и разные", () => {
		expect(isSameCaption(a, [{ path: "span", text: "Hello" }])).toBe(true);
		expect(isSameCaption(a, [{ path: "div", text: "Bye" }])).toBe(false);
		expect(isSameCaption(a, [])).toBe(false);
	});
});
