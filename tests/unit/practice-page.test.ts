// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPracticePage } from "../../src/adapters/platforms/youtube/practice-page";
import { buildDeck } from "../../src/core/practice/deck";

type Mount = Parameters<typeof createPracticePage>[0]["mountPanel"];
const deck = buildDeck({
	cues: [{ id: "0", startMs: 1000, endMs: 3000, text: "Red cats." }],
	repeats: "play",
	level: "all",
	asr: false,
});

const stops: (() => void)[] = [];

function setup() {
	document.body.innerHTML = '<div id="movie_player"></div>';
	const container = document.getElementById("movie_player") as HTMLElement;
	let paused = false;
	let rate = 1.25;
	let onAd: (ad: boolean) => void = () => {};
	let onExternal = () => {};
	let onFrame: (ms: number) => void = () => {};
	const player = {
		currentMs: () => 7000,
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
		onExternal: (cb: () => void) => {
			onExternal = cb;
		},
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
	let title = "A clip";
	const menuOpen: true[] = [];
	const mountPanel = vi.fn((_ctx: Parameters<Mount>[0]) => {
		const host = document.createElement("div");
		host.id = "words-ex-practice-panel";
		document.body.append(host);
		return {
			host,
			focus: vi.fn(),
			escape: () => menuOpen.splice(0).length > 0,
			focusBox: vi.fn(),
			destroy: () => host.remove(),
		};
	});
	const page = createPracticePage({
		container,
		player,
		videoId,
		active,
		blocked: () => why,
		notice,
		title: () => title,
		blurHeight: signal(0.35),
		setBlurHeight: () => {},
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
		openMenu: () => menuOpen.push(true),
		rate: () => rate,
		block: (text: string | null) => {
			why = text;
		},
		ad: (on: boolean) => onAd(on),
		frame: (ms = 0) => onFrame(ms),
		external: () => onExternal(),
		rename: (text: string) => {
			title = text;
		},
		ctx: () => {
			const ctx = mountPanel.mock.lastCall?.[0];
			if (!ctx) throw new Error("панели нет");
			return ctx;
		},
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
		expect(s.player.pause).toHaveBeenCalledTimes(2);
		expect(resized).toHaveBeenCalledTimes(2);
		expect(s.player.play).not.toHaveBeenCalled();
		await frames();
		expect(scrollTo).toHaveBeenCalledTimes(1);
		window.removeEventListener("resize", resized);
	});

	it("«Stop» панели закрывает игру, повторный вход работает", async () => {
		const s = setup();
		await s.page.enter();
		s.ctx().onStop();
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
		s.player.pause.mockClear();
		s.frame();
		expect(s.player.pause).not.toHaveBeenCalled();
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

	// Фраза звучит: кадр внутри её окна.
	const sounding = async () => {
		const s = setup();
		await s.page.enter();
		s.ctx().runner.begin(deck);
		s.frame(0);
		s.frame(800);
		expect(s.ctx().runner.game.value.stage.kind).toBe("phrase");
		return s;
	};

	it("выход посреди медленной фразы: пауза и прежняя скорость", async () => {
		const s = await sounding();
		s.ctx().runner.send("slower");
		expect(s.rate()).toBe(0.7);
		s.player.pause.mockClear();
		s.page.exit();
		expect(s.player.pause).toHaveBeenCalledTimes(1);
		expect(s.rate()).toBe(1.25);
		s.player.play.mockClear();
		s.frame(3500);
		s.external();
		expect(s.player.pause).toHaveBeenCalledTimes(1);
		expect(s.player.play).not.toHaveBeenCalled();
	});

	it("выход в рекламе и на другое видео паузу не ставит", async () => {
		const a = await sounding();
		a.ad(true);
		a.player.pause.mockClear();
		a.page.exit();
		expect(a.player.pause).not.toHaveBeenCalled();
		const b = await sounding();
		b.player.pause.mockClear();
		document.dispatchEvent(new Event("yt-navigate-start"));
		expect(b.player.pause).not.toHaveBeenCalled();
	});

	it("запустили мимо игры, пока пишут, — снова пауза", async () => {
		const s = await sounding();
		s.frame(3300);
		expect(s.ctx().runner.game.value.stage.kind).toBe("typing");
		s.player.pause.mockClear();
		s.external();
		expect(s.player.pause).toHaveBeenCalledTimes(1);
	});

	it("Esc сначала закрывает меню, потом игру", async () => {
		const s = setup();
		await s.page.enter();
		const esc = () =>
			window.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", cancelable: true }),
			);
		s.openMenu();
		esc();
		expect(s.active.value).toBe(true);
		esc();
		expect(s.active.value).toBe(false);
	});

	it("на входе панель знает место видео", async () => {
		const s = setup();
		await s.page.enter();
		expect(s.ctx().runner.place.value).toBe(7000);
	});

	it("повторный вход — новая игра; размытие — по названию", async () => {
		const s = await sounding();
		expect(s.ctx().blur.value).toBe(false);
		s.page.exit();
		s.rename("Song (Lyrics)");
		s.ad(true);
		await s.page.enter();
		expect(s.ctx().runner.game.value.stage.kind).toBe("start");
		expect(s.ctx().runner.ad.value).toBe(true);
		expect(s.ctx().blur.value).toBe(true);
	});
});
