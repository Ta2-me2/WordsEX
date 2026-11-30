// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPracticePage } from "../../src/adapters/platforms/youtube/practice-page";

const stops: (() => void)[] = [];

function setup() {
	document.body.innerHTML = '<div id="movie_player"></div>';
	const container = document.getElementById("movie_player") as HTMLElement;
	let paused = false;
	let rate = 1.25;
	let onAd: (ad: boolean) => void = () => {};
	let onFrame: (ms: number) => void = () => {};
	const player = {
		currentMs: () => 0,
		paused: () => paused,
		seek: vi.fn(),
		play: vi.fn(() => {
			paused = false;
		}),
		pause: vi.fn(() => {
			paused = true;
		}),
		onFrame: (cb: (ms: number) => void) => {
			onFrame = cb;
		},
		onExternal: () => {},
		onAd: (cb: (ad: boolean) => void) => {
			onAd = cb;
			cb(false);
		},
		rate: () => rate,
		setRate: (next: number) => {
			rate = next;
		},
	};
	const active = signal(false);
	const videoId = signal<string | null>("a");
	let why: string | null = null;
	const notice = vi.fn();
	const mountPanel = vi.fn((_onStop: () => void) => {
		const host = document.createElement("div");
		host.id = "words-ex-practice-panel";
		document.body.append(host);
		return { host, focus: vi.fn(), destroy: () => host.remove() };
	});
	const page = createPracticePage({
		container,
		player,
		videoId,
		active,
		blocked: () => why,
		notice,
		mountPanel,
	});
	stops.push(page.exit);
	return {
		page,
		player,
		active,
		videoId,
		notice,
		mountPanel,
		rate: () => rate,
		block: (text: string | null) => {
			why = text;
		},
		ad: (on: boolean) => onAd(on),
		frame: () => onFrame(0),
		resume: () => {
			paused = false;
		},
	};
}
const traces = () =>
	document.querySelectorAll(
		"#words-ex-practice-panel, #words-ex-practice-layer, #words-ex-practice-style, html[data-words-ex-practice]",
	).length;
const frames = () =>
	new Promise((done) =>
		requestAnimationFrame(() =>
			requestAnimationFrame(() => requestAnimationFrame(done)),
		),
	);

afterEach(async () => {
	for (const stop of stops.splice(0)) stop();
	// Отложенный возврат прокрутки не должен попасть в следующий тест.
	await frames();
	vi.restoreAllMocks();
});

describe("createPracticePage", () => {
	it("вход и выход: режим, пауза, resize; следов нет, видео не запущено", async () => {
		const s = setup();
		const resized = vi.fn();
		window.addEventListener("resize", resized);
		const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
		await s.page.enter();
		expect(s.active.value).toBe(true);
		expect(traces()).toBe(4);
		expect(s.player.pause).toHaveBeenCalledTimes(1);
		expect(resized).toHaveBeenCalledTimes(1);
		s.page.exit();
		expect(s.active.value).toBe(false);
		expect(traces()).toBe(0);
		expect(resized).toHaveBeenCalledTimes(2);
		expect(s.player.play).not.toHaveBeenCalled();
		await frames();
		expect(scrollTo).toHaveBeenCalledTimes(1);
		window.removeEventListener("resize", resized);
	});

	it("«Stop» панели закрывает игру, повторный вход работает", async () => {
		const s = setup();
		await s.page.enter();
		s.mountPanel.mock.lastCall?.[0]();
		expect(traces()).toBe(0);
		await s.page.enter();
		expect(traces()).toBe(4);
	});

	it("нельзя — сообщение, входа нет", async () => {
		const s = setup();
		s.block("collecting");
		await s.page.enter();
		expect(s.notice).toHaveBeenCalledWith("collecting");
		expect(s.active.value).toBe(false);
		expect(traces()).toBe(0);
	});

	it("видео не открыто — входа нет", async () => {
		const s = setup();
		s.videoId.value = null;
		await s.page.enter();
		expect(traces()).toBe(0);
	});

	it("два нажатия подряд — одна панель", async () => {
		const s = setup();
		await Promise.all([s.page.enter(), s.page.enter()]);
		await s.page.enter();
		expect(s.mountPanel).toHaveBeenCalledTimes(1);
	});

	it("видео в игре стоит, кроме рекламы; после выхода не трогаем", async () => {
		const s = setup();
		s.ad(true);
		await s.page.enter();
		s.frame();
		expect(s.player.pause).not.toHaveBeenCalled();
		s.ad(false);
		s.frame();
		expect(s.player.pause).toHaveBeenCalledTimes(1);
		s.page.exit();
		s.resume();
		s.frame();
		expect(s.player.pause).toHaveBeenCalledTimes(1);
	});

	it("замедление: скорость пользователя возвращается, второй раз не затирается", async () => {
		const s = setup();
		await s.page.enter();
		s.page.slow(true);
		expect(s.rate()).toBe(0.7);
		s.page.slow(true);
		s.page.exit();
		expect(s.rate()).toBe(1.25);
	});

	it("другое видео: выход без прокрутки — по событию YouTube и по адресу", async () => {
		const s = setup();
		const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
		await s.page.enter();
		document.dispatchEvent(new Event("yt-navigate-start"));
		expect(traces()).toBe(0);
		await s.page.enter();
		s.videoId.value = "b";
		expect(traces()).toBe(0);
		expect(s.active.value).toBe(false);
		await frames();
		expect(scrollTo).not.toHaveBeenCalled();
	});
});
