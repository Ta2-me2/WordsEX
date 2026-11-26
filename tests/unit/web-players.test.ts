import { describe, expect, it } from "vitest";
import {
	isFullscreenLabel,
	PLAYER_RULES,
	rootFits,
} from "../../src/adapters/platforms/web/players";

const rule = (name: string) => PLAYER_RULES.find((r) => r.name === name);

describe("rootFits", () => {
	const video = { width: 960, height: 540 };

	it("корень размером с видео подходит", () => {
		expect(rootFits(video, video)).toBe(true);
	});

	it("в 1,4 раза больше — ещё подходит", () => {
		expect(rootFits({ width: 1344, height: 756 }, video)).toBe(true);
	});

	it("вдвое больше — нет: это обёртка страницы", () => {
		expect(rootFits({ width: 1920, height: 1080 }, video)).toBe(false);
	});

	it("у видео нулевой размер — нет", () => {
		expect(rootFits(video, { width: 0, height: 0 })).toBe(false);
	});
});

describe("PLAYER_RULES", () => {
	it("video.js прячет .vjs-text-track-display", () => {
		expect(rule("video.js")?.hideCss).toContain(".vjs-text-track-display");
	});

	it("Alloha прячет .allplay__captions", () => {
		expect(rule("alloha")?.hideCss).toContain(".allplay__captions");
	});

	it("embf без CSS и последним: #player самый общий", () => {
		expect(rule("embf")?.hideCss).toBe("");
		expect(PLAYER_RULES.at(-1)?.name).toBe("embf");
	});

	it("у каждого правила есть корень", () => {
		for (const r of PLAYER_RULES) expect(r.root).not.toBe("");
	});
});

describe("isFullscreenLabel", () => {
	it("подписи кнопки полного экрана", () => {
		for (const label of [
			"Fullscreen",
			"Full screen",
			"vjs-fullscreen-control",
			"exit-full-screen",
			"Полноэкранный режим",
			"На весь экран",
		])
			expect(isFullscreenLabel(label)).toBe(true);
	});

	it("прочие кнопки — нет", () => {
		for (const label of ["allplay--full-ui", "Volume", "Settings", "Full HD"])
			expect(isFullscreenLabel(label)).toBe(false);
	});
});
