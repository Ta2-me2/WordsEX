import { afterEach, describe, expect, it, vi } from "vitest";
import type { Cue } from "../../src/core/cues";
import { uiLang } from "../../src/core/i18n";
import {
	alignOffset,
	clampOffset,
	formatOffset,
	nearCues,
	OFFSET_MAX_MS,
	shiftPlayer,
} from "../../src/core/offset";
import type { PlayerControl } from "../../src/core/ports";

function fakePlayer(withAd = false) {
	let frame: (ms: number) => void = () => {};
	const player: PlayerControl = {
		currentMs: () => 10_000,
		paused: () => true,
		seek: vi.fn(),
		play: vi.fn(),
		pause: vi.fn(),
		onFrame: (cb) => {
			frame = cb;
		},
		onExternal: vi.fn(),
		...(withAd && { onAd: vi.fn() }),
	};
	return { player, frame: (ms: number) => frame(ms) };
}

describe("clampOffset", () => {
	it("округляет до целых мс", () => {
		expect(clampOffset(1234.6)).toBe(1235);
	});
	it("ограничивает ±10 минут", () => {
		expect(clampOffset(OFFSET_MAX_MS + 1)).toBe(OFFSET_MAX_MS);
		expect(clampOffset(-OFFSET_MAX_MS - 5000)).toBe(-OFFSET_MAX_MS);
	});
	it("не число — 0", () => {
		expect(clampOffset(Number.NaN)).toBe(0);
		expect(clampOffset(Number.POSITIVE_INFINITY)).toBe(0);
	});
});

describe("alignOffset", () => {
	it("время видео минус начало реплики", () => {
		expect(alignOffset(9500, 5000)).toBe(4500);
		expect(alignOffset(3000, 5000)).toBe(-2000);
	});
});

describe("shiftPlayer", () => {
	it("время субтитров = время видео − сдвиг", () => {
		const { player } = fakePlayer();
		expect(shiftPlayer(player, () => 1500).currentMs()).toBe(8500);
	});

	it("перемотка — во время видео, не раньше нуля", () => {
		const { player } = fakePlayer();
		shiftPlayer(player, () => 1500).seek(2000);
		expect(player.seek).toHaveBeenLastCalledWith(3500);
		shiftPlayer(player, () => -1000).seek(500);
		expect(player.seek).toHaveBeenLastCalledWith(0);
	});

	it("кадры приходят во времени субтитров", () => {
		const { player, frame } = fakePlayer();
		const got: number[] = [];
		shiftPlayer(player, () => 1500).onFrame((ms) => got.push(ms));
		frame(6000);
		expect(got).toEqual([4500]);
	});

	it("сдвиг читается при каждом вызове", () => {
		const { player, frame } = fakePlayer();
		let offset = 0;
		const shifted = shiftPlayer(player, () => offset);
		const got: number[] = [];
		shifted.onFrame((ms) => got.push(ms));
		expect(shifted.currentMs()).toBe(10_000);
		offset = 2000;
		expect(shifted.currentMs()).toBe(8000);
		frame(5000);
		expect(got).toEqual([3000]);
	});

	it("play, pause, paused и onExternal — как у плеера", () => {
		const { player } = fakePlayer();
		const shifted = shiftPlayer(player, () => 1000);
		shifted.play();
		shifted.pause();
		const cb = () => {};
		shifted.onExternal(cb);
		expect(player.play).toHaveBeenCalledTimes(1);
		expect(player.pause).toHaveBeenCalledTimes(1);
		expect(player.onExternal).toHaveBeenCalledWith(cb);
		expect(shifted.paused()).toBe(true);
	});

	it("onAd есть, только если он есть у плеера", () => {
		expect(shiftPlayer(fakePlayer().player, () => 0).onAd).toBeUndefined();
		const { player } = fakePlayer(true);
		const shifted = shiftPlayer(player, () => 0);
		const cb = () => {};
		shifted.onAd?.(cb);
		expect(player.onAd).toHaveBeenCalledWith(cb);
	});
});

describe("nearCues", () => {
	// 10 реплик: i-я — с i*2 с до i*2+1 с.
	const cues: Cue[] = Array.from({ length: 10 }, (_, i) => ({
		id: String(i),
		startMs: i * 2000,
		endMs: i * 2000 + 1000,
		text: `cue ${i}`,
	}));
	const ids = (list: { cue: Cue }[]) => list.map(({ cue }) => cue.id);

	it("середина: 3 до, текущая и 3 после; идущая отмечена", () => {
		const got = nearCues(cues, 10_500);
		expect(ids(got)).toEqual(["2", "3", "4", "5", "6", "7", "8"]);
		expect(got.filter((c) => c.now).map((c) => c.cue.id)).toEqual(["5"]);
	});

	it("между репликами ни одна не идёт", () => {
		const got = nearCues(cues, 11_500);
		expect(ids(got)).toEqual(["2", "3", "4", "5", "6", "7", "8"]);
		expect(got.some((c) => c.now)).toBe(false);
	});

	it("до первой реплики — первые четыре", () => {
		expect(ids(nearCues(cues, -100))).toEqual(["0", "1", "2", "3"]);
	});

	it("конец дорожки — сколько есть", () => {
		expect(ids(nearCues(cues, 19_000))).toEqual(["6", "7", "8", "9"]);
	});

	it("пусто — пусто", () => {
		expect(nearCues([], 1000)).toEqual([]);
	});
});

describe("formatOffset", () => {
	afterEach(() => {
		uiLang.value = "en";
	});

	it("по-английски", () => {
		expect(formatOffset(0)).toBe("0 s");
		expect(formatOffset(1500)).toBe("+1.5 s");
		expect(formatOffset(-500)).toBe("−0.5 s");
	});

	it("по-русски — запятая", () => {
		uiLang.value = "ru";
		expect(formatOffset(0)).toBe("0 с");
		expect(formatOffset(1500)).toBe("+1,5 с");
	});
});
