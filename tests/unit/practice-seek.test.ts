// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPracticeSeek } from "../../src/adapters/platforms/youtube/practice-seek";

const closers: (() => void)[] = [];
afterEach(() => {
	for (const close of closers.splice(0)) close();
	vi.useRealTimers();
});

// Шкала 200 px на видео 20 с: 10 px — секунда.
function setup() {
	vi.useFakeTimers();
	document.body.innerHTML =
		'<div id="movie_player"><video></video><div class="ytp-progress-bar-container"><i></i></div></div><p></p>';
	const container = document.getElementById("movie_player") as HTMLElement;
	const video = container.querySelector("video") as HTMLVideoElement;
	Object.defineProperty(video, "duration", { value: 20 });
	const bar = container.querySelector("div") as HTMLElement;
	bar.getBoundingClientRect = () => new DOMRect(100, 0, 200, 12);
	let ms = 0;
	let ad = false;
	const log: string[] = [];
	const scrubbable = signal(true);
	const site = vi.fn();
	for (const type of ["pointerdown", "mousedown", "click", "mousemove"])
		bar.addEventListener(type, () => site(type));
	const done = vi.fn();
	const seek = createPracticeSeek({
		container,
		player: {
			currentMs: () => ms,
			seek: (to) => {
				ms = to;
				log.push(`seek ${to}`);
			},
		},
		runner: {
			scrubbable,
			scrub: () => log.push("scrub"),
			jump: (to) => log.push(`jump ${to}`),
		},
		isAd: () => ad,
		done,
	});
	closers.push(seek.destroy);
	const fire = (type: string, x = 0, el: Element = bar) =>
		el.dispatchEvent(
			new PointerEvent(type, {
				clientX: x,
				pointerId: 1,
				bubbles: true,
				cancelable: true,
			}),
		);
	return {
		seek,
		site,
		done,
		scrubbable,
		fire,
		outside: document.querySelector("p") as Element,
		inner: bar.querySelector("i") as Element,
		setAd: (on: boolean) => {
			ad = on;
		},
		take: () => log.splice(0),
	};
}

describe("createPracticeSeek", () => {
	it("тянем: сайт нажатия не видит, движение видит; место — после отпускания", () => {
		const s = setup();
		s.fire("pointerdown", 150, s.inner);
		s.fire("mousedown", 150);
		s.fire("mousemove", 160);
		s.fire("pointermove", 200, s.outside);
		expect(s.take()).toEqual(["scrub", "seek 5000", "seek 10000"]);
		s.fire("pointerup", 180, s.outside);
		expect(s.take()).toEqual(["seek 8000"]);
		vi.runAllTimers();
		expect(s.take()).toEqual(["jump 8000"]);
		expect(s.done).toHaveBeenCalledTimes(1);
		expect(s.site.mock.calls.flat()).toEqual(["mousemove"]);
	});
	it("в самый конец не пускаем: YouTube ушёл бы на следующее видео", () => {
		const s = setup();
		s.fire("pointerdown", 150);
		s.fire("pointerup", 900, s.outside);
		vi.runAllTimers();
		expect(s.take().at(-1)).toBe("jump 19400");
		s.fire("pointerdown", 20);
		expect(s.take()).toContain("seek 0");
	});
	it("второй проход: ползунок не двигается и сайту не достаётся", () => {
		const s = setup();
		s.scrubbable.value = false;
		s.fire("pointerdown", 150);
		s.fire("mousedown", 150);
		s.fire("pointerup", 150);
		vi.runAllTimers();
		expect(s.take()).toEqual([]);
		expect(s.site).not.toHaveBeenCalled();
	});
	it("в рекламе и после выхода шкала — сайта", () => {
		const s = setup();
		s.setAd(true);
		s.fire("pointerdown", 150);
		s.fire("mousedown", 150);
		expect(s.site).toHaveBeenCalledTimes(2);
		s.setAd(false);
		s.seek.destroy();
		s.fire("pointerdown", 150);
		expect(s.site).toHaveBeenCalledTimes(3);
		expect(s.take()).toEqual([]);
	});
	it("вышли, не отпустив, — игру не трогаем", () => {
		const s = setup();
		s.fire("pointerdown", 150);
		s.fire("pointerup", 150);
		s.seek.destroy();
		vi.runAllTimers();
		expect(s.take()).toEqual(["scrub", "seek 5000", "seek 5000"]);
	});
});
