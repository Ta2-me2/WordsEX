// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPracticeGuard } from "../../src/adapters/platforms/youtube/practice-guard";

let host: HTMLElement;
let layer: HTMLElement;
let input: HTMLInputElement;
let ad = false;
let guard: { destroy(): void };
const onEscape = vi.fn();
const focus = vi.fn();
const site = vi.fn();
const TYPES = ["keydown", "keyup", "click", "mousedown"];

beforeEach(() => {
	ad = false;
	vi.clearAllMocks();
	host = document.createElement("div");
	const shadow = host.attachShadow({ mode: "open" });
	input = document.createElement("input");
	shadow.append(input);
	layer = document.createElement("div");
	document.body.append(host, layer);
	for (const type of TYPES) document.addEventListener(type, site);
	guard = createPracticeGuard({
		host,
		layer,
		isAd: () => ad,
		onEscape,
		focus,
	});
});
afterEach(() => {
	guard.destroy();
	// Неотпущенные Esc прошлых нажатий ждут своего keyup.
	for (let i = 0; i < 5; i++) key(document.body, "Escape", {}, "keyup");
	for (const type of TYPES) document.removeEventListener(type, site);
	document.body.replaceChildren();
});

const key = (
	target: EventTarget,
	name: string,
	init: KeyboardEventInit = {},
	type = "keydown",
) => {
	const event = new KeyboardEvent(type, {
		key: name,
		bubbles: true,
		composed: true,
		cancelable: true,
		...init,
	});
	target.dispatchEvent(event);
	return event;
};
const mouse = (target: EventTarget, type = "click") => {
	const event = new MouseEvent(type, {
		bubbles: true,
		composed: true,
		cancelable: true,
	});
	target.dispatchEvent(event);
	return event;
};

describe("createPracticeGuard", () => {
	it("буква вне панели погашена, фокус — панели", () => {
		expect(key(document.body, "k").defaultPrevented).toBe(true);
		expect(site).not.toHaveBeenCalled();
		expect(focus).toHaveBeenCalledTimes(1);
		key(document.body, "k", {}, "keyup");
		expect(site).not.toHaveBeenCalled();
		expect(focus).toHaveBeenCalledTimes(1);
	});

	it("буква в панели доходит до поля, но не до сайта", () => {
		const field = vi.fn();
		input.addEventListener("keydown", field);
		expect(key(input, "m").defaultPrevented).toBe(false);
		expect(field).toHaveBeenCalledTimes(1);
		expect(site).not.toHaveBeenCalled();
		expect(focus).not.toHaveBeenCalled();
	});

	it("сочетания и F5 — браузеру", () => {
		expect(key(document.body, "r", { metaKey: true }).defaultPrevented).toBe(
			false,
		);
		expect(key(document.body, "F5").defaultPrevented).toBe(false);
		expect(site).toHaveBeenCalledTimes(2);
	});

	it("набор через IME не трогаем", () => {
		key(document.body, "Escape", { isComposing: true });
		expect(onEscape).not.toHaveBeenCalled();
	});

	it("Esc из панели и вне её — выход; повтор клавиши не считается", () => {
		key(input, "Escape");
		expect(onEscape).toHaveBeenCalledTimes(1);
		key(document.body, "Escape");
		expect(onEscape).toHaveBeenCalledTimes(2);
		key(document.body, "Escape", { repeat: true });
		expect(onEscape).toHaveBeenCalledTimes(2);
		expect(site).not.toHaveBeenCalled();
	});

	it("отпускание Esc погашено и после выхода — один раз", () => {
		onEscape.mockImplementationOnce(() => guard.destroy());
		key(document.body, "Escape");
		key(document.body, "k", {}, "keyup");
		expect(site).toHaveBeenCalledTimes(1);
		key(document.body, "Escape", {}, "keyup");
		expect(site).toHaveBeenCalledTimes(1);
		key(document.body, "Escape", {}, "keyup");
		expect(site).toHaveBeenCalledTimes(2);
	});

	it("Return, закрывший игру: отпускание до сайта не доходит", () => {
		key(input, "Enter");
		guard.destroy();
		key(document.body, "Enter", {}, "keyup");
		expect(site).not.toHaveBeenCalled();
		key(document.body, "Enter", {}, "keyup");
		expect(site).toHaveBeenCalledTimes(1);
	});

	it("клик по слою погашен, в рекламе — проходит", () => {
		expect(mouse(layer).defaultPrevented).toBe(true);
		mouse(layer, "mousedown");
		expect(site).not.toHaveBeenCalled();
		ad = true;
		expect(mouse(layer).defaultPrevented).toBe(false);
		expect(site).toHaveBeenCalledTimes(1);
	});

	it("клик в панели остаётся в панели", () => {
		expect(mouse(input).defaultPrevented).toBe(false);
		expect(site).not.toHaveBeenCalled();
	});

	it("после destroy всё доходит", () => {
		guard.destroy();
		key(document.body, "k");
		key(input, "k");
		mouse(layer);
		mouse(input);
		expect(site).toHaveBeenCalledTimes(4);
		expect(focus).not.toHaveBeenCalled();
	});
});
