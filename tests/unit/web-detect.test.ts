import { describe, expect, it } from "vitest";
import {
	adOverMain,
	isExcluded,
	isNewVideo,
	isPlayerCandidate,
	isWebHost,
	pickMainStable,
	shouldRelay,
	siteMatch,
	siteState,
	type VideoBox,
	type VideoInfo,
} from "../../src/adapters/platforms/web/detect";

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

describe("pickMainStable", () => {
	it("первый выбор — самое большое видео с длиной", () => {
		const list = [video({ width: 160, height: 90 }), video()];
		expect(pickMainStable(list, -1)).toBe(1);
	});

	it("держит текущее, пока оно не меньше 0,9 лучшего", () => {
		// Текущее 0,95 площади лучшего.
		const list = [
			video({ width: 912, height: 513 }),
			video({ width: 960, height: 540 }),
		];
		expect(pickMainStable(list, 0)).toBe(0);
	});

	it("меняет на лучшее при 0,8", () => {
		const list = [
			video({ width: 860, height: 483 }),
			video({ width: 960, height: 540 }),
		];
		expect(pickMainStable(list, 0)).toBe(1);
	});

	it("меняет, если текущее стало невидимым", () => {
		const list = [
			video({ visible: false }),
			video({ width: 800, height: 450 }),
		];
		expect(pickMainStable(list, 0)).toBe(1);
	});

	it("меняет, если у текущего нет длительности", () => {
		const list = [
			video({ durationSec: null }),
			video({ width: 800, height: 450 }),
		];
		expect(pickMainStable(list, 0)).toBe(1);
	});

	it("видео нет — -1", () => {
		expect(pickMainStable([], -1)).toBe(-1);
		expect(pickMainStable([video({ visible: false })], 0)).toBe(-1);
	});
});

const box = (over: Partial<VideoBox> = {}): VideoBox => ({
	left: 0,
	top: 0,
	width: 960,
	height: 540,
	playing: true,
	visible: true,
	...over,
});

describe("adOverMain", () => {
	const main = box();

	it("угловая заглушка 160×90 — не реклама", () => {
		expect(adOverMain(main, [box({ left: 800, width: 160, height: 90 })])).toBe(
			false,
		);
	});

	it("играющее видео на весь экран — реклама", () => {
		expect(adOverMain(main, [box()])).toBe(true);
	});

	it("то же на паузе — нет", () => {
		expect(adOverMain(main, [box({ playing: false })])).toBe(false);
	});

	it("невидимое — нет", () => {
		expect(adOverMain(main, [box({ visible: false })])).toBe(false);
	});

	it("видео рядом без пересечения — нет", () => {
		expect(adOverMain(main, [box({ left: 1000 })])).toBe(false);
	});

	it("закрывает ровно половину — реклама", () => {
		expect(adOverMain(main, [box({ width: 480 })])).toBe(true);
	});

	it("главное нулевого размера — нет", () => {
		expect(adOverMain(box({ width: 0 }), [box()])).toBe(false);
	});
});

describe("isNewVideo", () => {
	const id = (over = {}) => ({
		el: 1,
		src: "blob:a",
		durationSec: 3183 as number | null,
		...over,
	});

	it("первое видео — новое", () => {
		expect(isNewVideo(null, id())).toBe(true);
	});

	it("другой элемент — новое", () => {
		expect(isNewVideo(id(), id({ el: 2 }))).toBe(true);
	});

	it("тот же элемент и адрес — не новое", () => {
		expect(isNewVideo(id(), id())).toBe(false);
	});

	it("другой адрес при той же длине (±0,5 с) — не новое", () => {
		expect(isNewVideo(id(), id({ src: "blob:b", durationSec: 3183.3 }))).toBe(
			false,
		);
	});

	it("другой адрес и другая длина — новое", () => {
		expect(isNewVideo(id(), id({ src: "blob:b", durationSec: 2400 }))).toBe(
			true,
		);
	});

	it("другой адрес, длина одной из сторон неизвестна — новое", () => {
		expect(isNewVideo(id(), id({ src: "blob:b", durationSec: null }))).toBe(
			true,
		);
	});
});

describe("isWebHost", () => {
	it("YouTube и Netflix с поддоменами — нет", () => {
		expect(isWebHost("www.youtube.com")).toBe(false);
		expect(isWebHost("m.youtube.com")).toBe(false);
		expect(isWebHost("youtube.com")).toBe(false);
		expect(isWebHost("netflix.com")).toBe(false);
		expect(isWebHost("www.netflix.com")).toBe(false);
	});

	it("остальные сайты — да, в том числе с похожим именем", () => {
		expect(isWebHost("dexterfan.me")).toBe(true);
		expect(isWebHost("notyoutube.com")).toBe(true);
	});

	it("пустой хост — нет", () => {
		expect(isWebHost("")).toBe(false);
	});
});

describe("siteMatch", () => {
	it("шаблон адресов хоста", () => {
		expect(siteMatch("dexterfan.me")).toBe("*://dexterfan.me/*");
	});
});

describe("shouldRelay", () => {
	const base = {
		here: 0,
		main: 5,
		powerOn: true,
		key: "ArrowLeft" as const,
	};

	it("главный — этот кадр: клавиша его собственная", () => {
		expect(shouldRelay({ ...base, here: 5 })).toBe(false);
	});

	it("главного кадра нет — клавиша остаётся сайту", () => {
		expect(shouldRelay({ ...base, main: null })).toBe(false);
	});

	it("Words EX выключен «навсегда» — передаётся только E", () => {
		expect(shouldRelay({ ...base, powerOn: false })).toBe(false);
		expect(shouldRelay({ ...base, powerOn: false, key: "Space" })).toBe(false);
		expect(shouldRelay({ ...base, powerOn: false, key: "KeyE" })).toBe(true);
	});

	it("Words EX включён — стрелки, Пробел и правый Shift передаются", () => {
		for (const key of [
			"ArrowLeft",
			"ArrowRight",
			"ArrowUp",
			"ArrowDown",
			"Space",
			"ShiftRight",
		] as const)
			expect(shouldRelay({ ...base, key })).toBe(true);
	});
});

describe("isPlayerCandidate (Л8)", () => {
	it.each([
		["600 с без субтитров", { durationSec: 600 }, false, true],
		["599 с без субтитров", { durationSec: 599 }, false, false],
		["60 с с субтитрами", { durationSec: 60 }, true, true],
		["59 с с субтитрами", { durationSec: 59 }, true, false],
		["прямой эфир", { live: true }, true, false],
		["невидимое", { visible: false }, true, false],
		["319×180", { width: 319, height: 180 }, true, false],
		["320×179", { width: 320, height: 179 }, true, false],
		["320×180", { width: 320, height: 180 }, true, true],
		["длина неизвестна", { durationSec: null }, true, false],
		["ровно 12 часов", { durationSec: 43_200 }, false, true],
		["больше 12 часов", { durationSec: 43_201 }, true, false],
		["заглушка CNN", { durationSec: 360_000 }, true, false],
		["заглушка Twitch", { durationSec: 9_223_372_036_855 }, true, false],
	])("%s", (_, over, subtitles, expected) => {
		expect(isPlayerCandidate(video(over), subtitles)).toBe(expected);
	});
});

describe("isExcluded (Л8)", () => {
	it.each([
		["zoom.us", ["zoom.us"], true],
		["us02web.zoom.us", ["zoom.us"], true],
		["evil-zoom.us", ["zoom.us"], false],
		["zoom.us.evil.test", ["zoom.us"], false],
		["US02.Zoom.US", ["zoom.us"], true],
		["zoom.us", ["ZOOM.us"], true],
		["zoom.us.", ["zoom.us"], true],
		["zoom.us", ["zoom.us."], true],
		["zoom.us", [], false],
		["zoom.us", [""], false],
	])("%s в %j — %s", (host, excluded, expected) => {
		expect(isExcluded(host, excluded)).toBe(expected);
	});
});

describe("siteState (Л8)", () => {
	const base = {
		host: "site.test",
		sites: [] as string[],
		excluded: [] as string[],
		auto: true,
		found: true,
	};
	it.each([
		[
			"YouTube — всегда off",
			{ host: "m.youtube.com", sites: ["m.youtube.com"] },
			"off",
		],
		["Netflix — всегда off", { host: "www.netflix.com" }, "off"],
		["хост неизвестен", { host: "" }, "off"],
		["включён", { sites: ["site.test"] }, "on"],
		[
			"включён при выключенной настройке",
			{ sites: ["site.test"], auto: false },
			"on",
		],
		[
			"включён и в исключениях",
			{ sites: ["site.test"], excluded: ["site.test"] },
			"on",
		],
		["включён без находки", { sites: ["site.test"], found: false }, "on"],
		["настройка выключена", { auto: false }, "off"],
		["исключение", { excluded: ["site.test"] }, "off"],
		["плеер найден", {}, "offer"],
		["плеера нет", { found: false }, "off"],
	])("%s", (_, over, expected) => {
		expect(siteState({ ...base, ...over })).toBe(expected);
	});
});
