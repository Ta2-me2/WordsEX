import { describe, expect, it, vi } from "vitest";
import { createNetflixPlayer } from "../../src/adapters/platforms/netflix/player";

// Поддельный <video>: события и время, запись currentTime ловится отдельно.
function fakeVideo() {
	const target = new EventTarget();
	let time = 0;
	const writes: number[] = [];
	const video = Object.defineProperties(target, {
		paused: { value: true },
		currentTime: {
			get: () => time,
			set: (value: number) => {
				writes.push(value);
				time = value;
			},
		},
	});
	const at = (ms: number, event: string) => {
		time = ms / 1000;
		target.dispatchEvent(new Event(event));
	};
	return { video: video as unknown as HTMLVideoElement, writes, at };
}

function setup() {
	const v = fakeVideo();
	const send = vi.fn();
	let clock = 0;
	const player = createNetflixPlayer(v.video, send, () => clock);
	const external = vi.fn();
	player.onExternal(external);
	return { ...v, send, player, external, tick: (ms: number) => (clock += ms) };
}

describe("createNetflixPlayer", () => {
	it("seek, play и pause уходят командами, currentTime не пишется (M7375)", () => {
		const { player, send, writes } = setup();
		player.seek(4000);
		player.play();
		player.pause();
		expect(send.mock.calls).toEqual([["seek", 4000], ["play"], ["pause"]]);
		expect(writes).toEqual([]);
	});

	it("seeking и play в течение 1,5 с после нашей команды — наши, даже далеко от цели", () => {
		const { player, at, external, tick } = setup();
		player.seek(4000);
		at(2100, "seeking");
		tick(400);
		at(4000, "seeking");
		at(4000, "play");
		tick(1000);
		at(4100, "play");
		expect(external).not.toHaveBeenCalled();
	});

	it("видео грузится: наша перемотка доходит через 3 с — наша, и play за ней тоже", () => {
		const { player, at, external, tick } = setup();
		player.seek(4000);
		player.play();
		tick(3000);
		at(4001, "seeking");
		tick(20);
		at(4001, "play");
		expect(external).not.toHaveBeenCalled();

		tick(3000);
		at(9000, "seeking");
		expect(external).toHaveBeenCalledTimes(1);
	});

	it("после окна перемотка и play пользователя — внешние", () => {
		const { player, at, external, tick } = setup();
		player.seek(4000);
		tick(1600);
		at(12000, "seeking");
		expect(external).toHaveBeenCalledTimes(1);
		at(12000, "play");
		expect(external).toHaveBeenCalledTimes(2);
	});

	it("pause окно не открывает: перемотка пользователя на паузе — внешняя", () => {
		const { player, at, external, tick } = setup();
		player.seek(4000);
		tick(2000);
		player.pause();
		at(9000, "seeking");
		expect(external).toHaveBeenCalledTimes(1);
	});

	it("кадры до прихода перемотки в навигацию не идут; дошла по кадру — без seeking в цель", () => {
		vi.useFakeTimers();
		try {
			const { player, at, tick } = setup();
			const frames: number[] = [];
			player.onFrame((ms) => frames.push(ms));
			at(9000, "timeupdate");
			player.seek(4000);
			vi.advanceTimersByTime(50);
			expect(frames).toEqual([]);

			// Netflix прислал seeking не в цель (внутри окна) — кадры всё ещё держим.
			at(3500, "seeking");
			vi.advanceTimersByTime(50);
			expect(frames).toEqual([]);

			tick(2000);
			at(3900, "timeupdate");
			vi.advanceTimersByTime(20);
			expect(frames.at(-1)).toBe(3900);
		} finally {
			vi.useRealTimers();
		}
	});

	it("новая серия — новый <video>: время, события и кадры — с него, старый молчит", () => {
		vi.useFakeTimers();
		try {
			const { player, at: atOld, external, tick } = setup();
			const frames: number[] = [];
			player.onFrame((ms) => frames.push(ms));
			const next = fakeVideo();
			player.setVideo(next.video);
			tick(5000);

			atOld(9000, "seeking");
			expect(external).not.toHaveBeenCalled();
			next.at(2500, "timeupdate");
			expect(player.currentMs()).toBe(2500);
			vi.advanceTimersByTime(20);
			expect(frames.at(-1)).toBe(2500);
			expect(frames).not.toContain(9000);

			next.at(7000, "seeking");
			expect(external).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it("время читается с видео", () => {
		const { player, at } = setup();
		at(1234, "timeupdate");
		expect(player.currentMs()).toBe(1234);
	});
});
