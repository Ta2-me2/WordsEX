// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { describe, expect, it, vi } from "vitest";
import type { Cue } from "../../src/core/cues";
import type { Mode } from "../../src/core/navigation";
import type { SubtitleSource } from "../../src/core/ports";
import type { PowerState } from "../../src/core/power-state";
import { startSession } from "../../src/core/session";

const cues: Cue[] = [
	{ id: "0", startMs: 1000, endMs: 3000, text: "First line." },
	{ id: "1", startMs: 4000, endMs: 6000, text: "Second line." },
];
const words = [{ text: "First", startMs: 1000, endMs: 1300 }];
const track = {
	videoKey: "youtube:abc",
	trackKey: "youtube:abc:en.human",
	cues,
};

function start(on: boolean, mode: Mode = "hear", withPractice = true) {
	const enabled = signal(on);
	const practice = signal(false);
	let onTrack: Parameters<SubtitleSource["onTrack"]>[0] = () => {};
	let onAd: (ad: boolean) => void = () => {};
	const setActive = vi.fn();
	const overlay = {
		show: vi.fn(),
		hide: vi.fn(),
		toggleReveal: vi.fn(),
		setNative: vi.fn(),
	};
	const translation = {
		setTrack: vi.fn(),
		translations: signal(new Map()),
		gesture: vi.fn(),
	};
	const player = {
		currentMs: () => 4500,
		paused: () => true,
		seek: vi.fn(),
		play: vi.fn(),
		pause: vi.fn(),
		onFrame: () => {},
		onExternal: () => {},
		onAd: (cb: (ad: boolean) => void) => {
			onAd = cb;
			cb(false);
		},
	};
	const session = startSession({
		player,
		source: {
			onTrack: (cb) => {
				onTrack = cb;
			},
			onReset: () => {},
			setActive,
		},
		overlay,
		tab: {
			enabled,
			mode: signal(mode),
			cycleVideo: vi.fn(),
		} as unknown as PowerState,
		label: "тест",
		translation,
		...(withPractice && { practice }),
	});
	return {
		session,
		enabled,
		practice,
		setActive,
		overlay,
		translation,
		player,
		track: (extra: object = {}) => onTrack({ ...track, ...extra }, "abc"),
		ad: (value: boolean) => onAd(value),
	};
}

describe("сессия и Practice", () => {
	it("EX выключен: игра держит дорожку и перевод, выход отпускает", () => {
		const s = start(false);
		expect(s.setActive.mock.calls).toEqual([[false]]);
		s.practice.value = true;
		expect(s.setActive.mock.calls).toEqual([[false], [true]]);
		s.track();
		expect(s.session.subtitles.value.kind).toBe("track");
		expect(s.overlay.show).not.toHaveBeenCalled();
		expect(s.translation.setTrack.mock.calls).toEqual([
			[null],
			[expect.objectContaining({ trackKey: track.trackKey })],
		]);
		s.practice.value = false;
		expect(s.setActive.mock.calls).toEqual([[false], [true], [false]]);
		expect(s.translation.setTrack.mock.lastCall).toEqual([null]);
	});

	it("EX включён: вход и выход перевод не трогают", () => {
		const s = start(true);
		s.track();
		s.translation.setTrack.mockClear();
		s.practice.value = true;
		s.practice.value = false;
		expect(s.translation.setTrack).not.toHaveBeenCalled();
	});

	it("EX выключили посреди игры: перевод идёт до выхода", () => {
		const s = start(true);
		s.practice.value = true;
		s.track();
		s.translation.setTrack.mockClear();
		s.enabled.value = false;
		expect(s.translation.setTrack).not.toHaveBeenCalled();
		s.practice.value = false;
		expect(s.translation.setTrack.mock.calls).toEqual([[null]]);
	});

	it("новый вход прежнюю дорожку не переводит: ждёт новую", () => {
		const s = start(false);
		s.practice.value = true;
		s.track();
		s.practice.value = false;
		s.translation.setTrack.mockClear();
		s.practice.value = true;
		expect(s.translation.setTrack).not.toHaveBeenCalled();
		s.track({ trackKey: "youtube:b:en.human" });
		expect(s.translation.setTrack.mock.lastCall?.[0]?.trackKey).toBe(
			"youtube:b:en.human",
		);
	});

	it("EX включён, «всегда»: источник не дёргается, фраза прячется и возвращается", () => {
		const s = start(true, "always");
		s.track();
		expect(s.overlay.show).toHaveBeenCalledTimes(1);
		s.overlay.hide.mockClear();
		s.practice.value = true;
		expect(s.overlay.hide).toHaveBeenCalledTimes(1);
		s.practice.value = false;
		expect(s.overlay.show).toHaveBeenCalledTimes(2);
		expect(s.overlay.show.mock.lastCall?.[0].text).toBe("Second line.");
		expect(s.setActive.mock.calls).toEqual([[true]]);
	});

	it("клавиши и «Проиграть» в игре молчат, после — работают", () => {
		const s = start(true);
		s.track();
		s.practice.value = true;
		expect(s.session.press("ArrowLeft")).toBe(false);
		expect(s.session.press("KeyE")).toBe(false);
		s.session.replay("youtube:abc", 1000);
		expect(s.player.seek).not.toHaveBeenCalled();
		s.practice.value = false;
		expect(s.session.press("ArrowLeft")).toBe(true);
		expect(s.player.seek).toHaveBeenCalled();
	});

	it("реклама в игре: её конец навигацию не включает", () => {
		const s = start(true, "always");
		s.track();
		s.practice.value = true;
		s.overlay.show.mockClear();
		s.ad(true);
		s.ad(false);
		expect(s.overlay.show).not.toHaveBeenCalled();
		s.practice.value = false;
		expect(s.overlay.show).toHaveBeenCalledTimes(1);
	});

	it("вышли во время рекламы: навигация ждёт её конца", () => {
		const s = start(true, "always");
		s.track();
		s.practice.value = true;
		s.overlay.show.mockClear();
		s.ad(true);
		s.practice.value = false;
		expect(s.overlay.show).not.toHaveBeenCalled();
		s.ad(false);
		expect(s.overlay.show).toHaveBeenCalledTimes(1);
	});

	it("EX включили во время игры: перевод получает дорожку, оверлей молчит", () => {
		const s = start(false, "always");
		s.practice.value = true;
		s.track();
		s.enabled.value = true;
		expect(s.translation.setTrack.mock.lastCall?.[0]?.trackKey).toBe(
			track.trackKey,
		);
		expect(s.overlay.show).not.toHaveBeenCalled();
		s.practice.value = false;
		expect(s.overlay.show).toHaveBeenCalledTimes(1);
		expect(s.setActive.mock.calls).toEqual([[false], [true]]);
	});

	it("context: ключ дорожки и поток слов автосубтитров", () => {
		const s = start(true);
		expect(s.session.context()).toEqual({ cues: [] });
		s.track({ words });
		expect(s.session.context()).toMatchObject({
			videoKey: track.videoKey,
			trackKey: track.trackKey,
			words,
		});
	});

	it("без practice (Netflix, сайты) — как раньше", () => {
		const s = start(true, "always", false);
		s.track();
		expect(s.overlay.show).toHaveBeenCalledTimes(1);
		s.overlay.hide.mockClear();
		s.enabled.value = false;
		expect(s.overlay.hide).toHaveBeenCalledTimes(1);
		expect(s.setActive.mock.calls).toEqual([[true], [false]]);
	});
});
