// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
	installSubtitleHook,
	isSubtitleText,
	REPLAY_EVENT,
	SUBTITLE_EVENT,
	skipContentType,
} from "../../src/adapters/platforms/web/hook";

const VTT = "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello there.\n";
const SRT = "1\n00:00:01,000 --> 00:00:03,000\nHello there.\n";

describe("isSubtitleText", () => {
	it.each([
		["WebVTT", VTT],
		["WebVTT с BOM", `﻿${VTT}`],
		["SRT", SRT],
		["ASS", "[Script Info]\nTitle: x\n"],
		["TTML", '<?xml version="1.0"?><tt xmlns="http://www.w3.org/ns/ttml">'],
	])("%s — субтитры", (_, text) => {
		expect(isSubtitleText(text)).toBe(true);
	});

	it.each([
		["плейлист HLS", "#EXTM3U\n#EXT-X-VERSION:3\n"],
		["JSON", '{"subtitles":[]}'],
		["HTML", "<!doctype html><html></html>"],
		["байты сегмента", "G@\u0000\u0010\u0000\u0000°\r"],
	])("%s — не субтитры", (_, text) => {
		expect(isSubtitleText(text)).toBe(false);
	});
});

describe("skipContentType", () => {
	it("видео, звук, картинки и шрифты не смотрим, текст и неизвестное — смотрим", () => {
		expect(skipContentType("video/mp2t")).toBe(true);
		expect(skipContentType("image/png")).toBe(true);
		expect(skipContentType("text/vtt")).toBe(false);
		expect(skipContentType("application/octet-stream")).toBe(false);
		expect(skipContentType("")).toBe(false);
	});
});

/** Окно happy-dom с подменённым `fetch`: ответ по адресу. */
function fakeWindow(bodies: Record<string, string>) {
	const win = window as Window &
		typeof globalThis & { __wordsExHook?: boolean };
	delete win.__wordsExHook;
	win.fetch = (async (input: RequestInfo | URL) => {
		const url = String(input);
		return new Response(bodies[url] ?? "", {
			headers: { "content-type": "text/plain" },
		});
	}) as typeof fetch;
	return win;
}

const caught = () => {
	const got: { url: string; text: string }[] = [];
	document.addEventListener(SUBTITLE_EVENT, (event) => {
		got.push(JSON.parse(String((event as CustomEvent).detail)));
	});
	return got;
};

const settle = () => new Promise((r) => setTimeout(r, 30));

describe("installSubtitleHook", () => {
	it("ответ fetch с субтитрами уходит событием с текстом; прочее — нет; страница получает ответ как обычно", async () => {
		const win = fakeWindow({
			"https://cdn.test/opaque/abc": VTT,
			"https://cdn.test/page": "<html></html>",
		});
		installSubtitleHook(win);
		const got = caught();
		const res = await win.fetch("https://cdn.test/opaque/abc");
		expect(await res.text()).toBe(VTT);
		await win.fetch("https://cdn.test/page");
		await settle();
		expect(got).toEqual([{ url: "https://cdn.test/opaque/abc", text: VTT }]);
	});

	it("повтор по просьбе скрипта сайта: пойманное до его запуска не теряется", async () => {
		const win = fakeWindow({ "https://cdn.test/s.srt": SRT });
		installSubtitleHook(win);
		await win.fetch("https://cdn.test/s.srt");
		await settle();
		const got = caught();
		document.dispatchEvent(new CustomEvent(REPLAY_EVENT));
		expect(got.map((g) => g.url)).toContain("https://cdn.test/s.srt");
	});

	it("вторая установка ничего не оборачивает заново", () => {
		const win = fakeWindow({});
		installSubtitleHook(win);
		const once = win.fetch;
		installSubtitleHook(win);
		expect(win.fetch).toBe(once);
	});
});
