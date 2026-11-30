import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHtml5Player } from "../../src/adapters/platforms/html5-player";

// Поддельный <video>: события, время и пауза; `play()` шлёт событие сразу, как браузер.
function fakeVideo() {
	const target = new EventTarget();
	let time = 0;
	let paused = true;
	const video = Object.defineProperties(target, {
		paused: { get: () => paused },
		currentTime: {
			get: () => time,
			set: (value: number) => {
				time = value;
			},
		},
		play: {
			value: () => {
				const was = paused;
				paused = false;
				if (was) target.dispatchEvent(new Event("play"));
				return Promise.resolve();
			},
		},
		pause: {
			value: () => {
				paused = true;
			},
		},
	});
	const at = (ms: number, event: string) => {
		time = ms / 1000;
		target.dispatchEvent(new Event(event));
	};
	const setPaused = (value: boolean) => {
		paused = value;
	};
	return { video: video as unknown as HTMLVideoElement, at, setPaused };
}

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("createHtml5Player", () => {
	it("своя перемотка — не внешняя, чужая — внешняя", () => {
		const v = fakeVideo();
		const player = createHtml5Player(v.video);
		const external = vi.fn();
		player.onExternal(external);
		player.seek(4000);
		v.at(4000, "seeking");
		expect(external).not.toHaveBeenCalled();
		v.at(9000, "seeking");
		expect(external).toHaveBeenCalledTimes(1);
	});

	it("после seeked свой отсчёт сброшен: seeking в старую цель — уже внешний", () => {
		const v = fakeVideo();
		const player = createHtml5Player(v.video);
		const external = vi.fn();
		player.onExternal(external);
		player.seek(4000);
		v.at(4000, "seeking");
		v.at(4000, "seeked");
		v.at(4000, "seeking");
		expect(external).toHaveBeenCalledTimes(1);
	});

	it("свой play — не внешний, чужой — внешний", () => {
		const v = fakeVideo();
		const player = createHtml5Player(v.video);
		const external = vi.fn();
		player.onExternal(external);
		player.play();
		expect(external).not.toHaveBeenCalled();
		v.setPaused(true);
		v.video.dispatchEvent(new Event("play"));
		expect(external).toHaveBeenCalledTimes(1);
	});

	it("currentMs, paused и pause идут в видео", () => {
		const v = fakeVideo();
		const player = createHtml5Player(v.video);
		v.at(2500, "timeupdate");
		expect(player.currentMs()).toBe(2500);
		expect(player.paused()).toBe(true);
		player.play();
		expect(player.paused()).toBe(false);
		player.pause();
		expect(player.paused()).toBe(true);
	});

	it("скорость: высота тона сохраняется", () => {
		const v = fakeVideo();
		v.video.playbackRate = 1.25;
		const player = createHtml5Player(v.video);
		expect(player.rate?.()).toBe(1.25);
		player.setRate?.(0.7);
		expect(v.video.playbackRate).toBe(0.7);
		expect(v.video.preservesPitch).toBe(true);
	});

	it("setVideo: время и события — с нового видео, старого — игнорируются", () => {
		const a = fakeVideo();
		const b = fakeVideo();
		const player = createHtml5Player(a.video);
		const external = vi.fn();
		const frames: number[] = [];
		player.onExternal(external);
		player.onFrame((ms) => frames.push(ms));
		a.at(1000, "timeupdate");
		b.at(2000, "timeupdate");
		player.setVideo(b.video);
		expect(player.currentMs()).toBe(2000);
		a.at(7000, "seeking");
		expect(external).not.toHaveBeenCalled();
		b.at(9000, "seeking");
		expect(external).toHaveBeenCalledTimes(1);
		// Кадры идут только с нового видео: на паузе время кадра — его `currentTime`.
		frames.length = 0;
		a.at(1000, "timeupdate");
		b.at(2000, "timeupdate");
		vi.advanceTimersByTime(40);
		expect(frames.length).toBeGreaterThan(0);
		expect(new Set(frames)).toEqual(new Set([2000]));
	});

	it("onAd: сразу текущее, затем только изменения", () => {
		const v = fakeVideo();
		let ad = false;
		let notify = () => {};
		const player = createHtml5Player(v.video, {
			current: () => ad,
			watch: (f) => {
				notify = f;
			},
		});
		const seen: boolean[] = [];
		player.onAd?.((on) => seen.push(on));
		expect(seen).toEqual([false]);
		ad = true;
		notify();
		notify();
		expect(seen).toEqual([false, true]);
		ad = false;
		notify();
		expect(seen).toEqual([false, true, false]);
	});

	it("без источника рекламы onAd нет", () => {
		const player = createHtml5Player(fakeVideo().video);
		expect(player.onAd).toBeUndefined();
	});
});
