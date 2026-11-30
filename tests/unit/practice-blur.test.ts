// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPracticeBlur } from "../../src/adapters/platforms/youtube/practice-blur";
import { createPracticeGuard } from "../../src/adapters/platforms/youtube/practice-guard";

const opened: (() => void)[] = [];
const site = vi.fn();
const TYPES = ["pointerdown", "pointermove", "pointerup", "pointercancel"];

function setup(video = true) {
	document.body.innerHTML =
		'<div id="p"><video></video><div id="layer"></div></div><div id="host"></div>';
	const get = <T extends HTMLElement>(sel: string) =>
		document.querySelector(sel) as T;
	const container = get("#p");
	const layer = get("#layer");
	// Плеер 400×300, кадр — с полями по 50 сверху и снизу.
	layer.getBoundingClientRect = () => new DOMRect(10, 0, 400, 300);
	if (video)
		get("video").getBoundingClientRect = () => new DOMRect(10, 50, 400, 200);
	const on = signal(true);
	const hiding = signal(true);
	const height = signal(0.5);
	const setHeight = vi.fn((v: number) => {
		height.value = v;
	});
	let ad = false;
	const blur = createPracticeBlur({
		container,
		layer,
		on,
		hiding,
		height,
		setHeight,
		isAd: () => ad,
	});
	const guard = createPracticeGuard({
		host: get("#host"),
		layer,
		isAd: () => ad,
		onEscape: () => {},
		focus: () => {},
	});
	for (const type of TYPES) document.addEventListener(type, site);
	const strip = get("#words-ex-practice-blur");
	const grip = get("#words-ex-practice-blur-grip");
	opened.push(() => {
		blur.destroy();
		guard.destroy();
	});
	const pointer = (
		type: string,
		clientY = 0,
		target: Element = document.body,
		button = 0,
	) =>
		target.dispatchEvent(
			new PointerEvent(type, {
				bubbles: true,
				composed: true,
				cancelable: true,
				clientY,
				button,
			}),
		);
	return {
		on,
		hiding,
		height,
		setHeight,
		blur,
		strip,
		layer,
		pointer,
		grab: (button = 0) => pointer("pointerdown", 150, grip, button),
		ad: () => {
			ad = true;
		},
		box: () => {
			const { left, top, width, height: h } = strip.style;
			return [left, top, width, h].map(Number.parseFloat);
		},
	};
}

afterEach(() => {
	for (const close of opened.splice(0)) close();
	for (const type of TYPES) document.removeEventListener(type, site);
	site.mockClear();
	document.body.replaceChildren();
});

describe("createPracticeBlur", () => {
	it("видна, пока включена и ответ не проверен", () => {
		const s = setup();
		for (const on of [true, false])
			for (const hiding of [true, false]) {
				s.on.value = on;
				s.hiding.value = hiding;
				expect(s.strip.hidden).toBe(!(on && hiding));
			}
	});

	it("стоит по кадру, а не по плееру; видео без размера — по слою", () => {
		const s = setup();
		expect(s.box()).toEqual([0, 150, 400, 100]);
		s.height.value = 0.25;
		expect(s.box()).toEqual([0, 200, 400, 50]);
		expect(setup(false).box()).toEqual([0, 150, 400, 150]);
		const away = setup();
		const video = document.querySelector("video") as HTMLVideoElement;
		video.getBoundingClientRect = () => new DOMRect(10, -200, 400, 200);
		window.dispatchEvent(new Event("resize"));
		expect(away.box()).toEqual([0, 150, 400, 150]);
	});

	it("край тянется: видно сразу, пишется раз, сайту не уходит", () => {
		const s = setup();
		s.grab();
		s.pointer("pointermove", 90);
		expect(s.box()).toEqual([0, 90, 400, 160]);
		expect(s.setHeight).not.toHaveBeenCalled();
		s.pointer("pointerup", 90);
		expect(s.setHeight.mock.calls).toEqual([[0.8]]);
		expect(site).not.toHaveBeenCalled();
		s.pointer("pointermove", 200);
		expect(s.box()).toEqual([0, 90, 400, 160]);
		expect(site).toHaveBeenCalledTimes(1);
	});

	it("не выше кадра и не ниже десятой доли", () => {
		const s = setup();
		for (const [y, want] of [
			[0, 1],
			[290, 0.1],
		] as const) {
			s.grab();
			s.pointer("pointermove", y);
			s.pointer("pointerup", y);
			expect(s.setHeight).toHaveBeenLastCalledWith(want);
		}
	});

	it("отмена возвращает прежнюю высоту", () => {
		const s = setup();
		s.grab();
		s.pointer("pointermove", 90);
		s.pointer("pointercancel");
		expect(s.box()).toEqual([0, 150, 400, 100]);
		expect(s.setHeight).not.toHaveBeenCalled();
	});

	it("погасла посреди движения — бросаем", () => {
		const s = setup();
		s.grab();
		s.pointer("pointermove", 90);
		s.hiding.value = false;
		s.pointer("pointerup", 90);
		expect(s.setHeight).not.toHaveBeenCalled();
	});

	it("не тянется правой кнопкой, мимо края и в рекламе", () => {
		const s = setup();
		const tryDrag = () => {
			s.pointer("pointermove", 90);
			s.pointer("pointerup", 90);
			expect(s.setHeight).not.toHaveBeenCalled();
		};
		s.grab(2);
		tryDrag();
		s.pointer("pointerdown", 150, s.strip);
		tryDrag();
		s.ad();
		s.grab();
		tryDrag();
	});

	it("destroy: ни полосы, ни слушателей", () => {
		const s = setup();
		s.grab();
		s.blur.destroy();
		s.pointer("pointerup", 90);
		expect(s.setHeight).not.toHaveBeenCalled();
		expect(s.layer.childElementCount).toBe(0);
		s.height.value = 0.1;
		expect(s.box()).toEqual([0, 150, 400, 100]);
	});
});
