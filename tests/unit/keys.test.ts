// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { type Key, listenKeys } from "../../src/core/keys";

const got: Key[] = [];
listenKeys((key) => {
	got.push(key);
	return true;
});

function press(init: KeyboardEventInit, target: EventTarget = document.body) {
	got.length = 0;
	const event = new KeyboardEvent("keydown", {
		bubbles: true,
		cancelable: true,
		composed: true,
		...init,
	});
	target.dispatchEvent(event);
	return { keys: [...got], prevented: event.defaultPrevented };
}

describe("listenKeys", () => {
	it("H — по физической клавише, и на русской раскладке", () => {
		expect(press({ key: "h", code: "KeyH" })).toEqual({
			keys: ["KeyH"],
			prevented: true,
		});
		expect(press({ key: "р", code: "KeyH" }).keys).toEqual(["KeyH"]);
	});

	it("E — по физической клавише, и на русской раскладке (этап 3c)", () => {
		expect(press({ key: "e", code: "KeyE" })).toEqual({
			keys: ["KeyE"],
			prevented: true,
		});
		expect(press({ key: "у", code: "KeyE" }).keys).toEqual(["KeyE"]);
		expect(press({ key: "E", code: "KeyE", shiftKey: true }).keys).toEqual([]);
	});

	it("стрелки и Пробел — по key", () => {
		expect(press({ key: "ArrowLeft", code: "ArrowLeft" }).keys).toEqual([
			"ArrowLeft",
		]);
		expect(press({ key: " ", code: "Space" }).keys).toEqual(["Space"]);
		expect(press({ key: "ArrowUp", code: "ArrowUp" })).toEqual({
			keys: ["ArrowUp"],
			prevented: true,
		});
	});

	it("правый Shift — своя клавиша, левый — не наш", () => {
		expect(press({ key: "Shift", code: "ShiftRight", shiftKey: true })).toEqual(
			{
				keys: ["ShiftRight"],
				prevented: true,
			},
		);
		expect(
			press({ key: "Shift", code: "ShiftLeft", shiftKey: true }).keys,
		).toEqual([]);
	});

	it("с модификаторами и чужие клавиши не трогает", () => {
		expect(press({ key: "H", code: "KeyH", shiftKey: true })).toEqual({
			keys: [],
			prevented: false,
		});
		expect(press({ key: "h", code: "KeyH", metaKey: true }).keys).toEqual([]);
		expect(press({ key: "j", code: "KeyJ" }).keys).toEqual([]);
	});

	it("в поле ввода не трогает", () => {
		const input = document.createElement("input");
		document.body.append(input);
		expect(
			press({ key: "Shift", code: "ShiftRight", shiftKey: true }, input).keys,
		).toEqual([]);
		expect(press({ key: "р", code: "KeyH" }, input)).toEqual({
			keys: [],
			prevented: false,
		});
		input.remove();
	});
});

describe("отпускание клавиши", () => {
	function release(init: KeyboardEventInit) {
		const event = new KeyboardEvent("keyup", {
			bubbles: true,
			cancelable: true,
			composed: true,
			...init,
		});
		document.body.dispatchEvent(event);
		return event.defaultPrevented;
	}

	it("погашенная клавиша гасится и при отпускании — один раз", () => {
		press({ key: " ", code: "Space" });
		expect(release({ key: " ", code: "Space" })).toBe(true);
		expect(release({ key: " ", code: "Space" })).toBe(false);
	});

	it("клавиша, ушедшая сайту, при отпускании тоже уходит", () => {
		press({ key: "j", code: "KeyJ" });
		expect(release({ key: "j", code: "KeyJ" })).toBe(false);
	});
});
