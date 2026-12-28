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
	it("H больше не наша (этап 27): уходит сайту", () => {
		expect(press({ key: "h", code: "KeyH" })).toEqual({
			keys: [],
			prevented: false,
		});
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

	it("< и > — по месту на клавиатуре, при любой раскладке; с Shift — сайту", () => {
		for (const key of [",", "б", ";"])
			expect(press({ key, code: "Comma" })).toEqual({
				keys: ["Comma"],
				prevented: true,
			});
		expect(press({ key: "ю", code: "Period" }).keys).toEqual(["Period"]);
		expect(press({ key: ">", code: "Period", shiftKey: true })).toEqual({
			keys: [],
			prevented: false,
		});
		expect(press({ key: ",", code: "Comma", metaKey: true }).keys).toEqual([]);
		// Русская «б» на своей клавише, а не запятая с цифрового блока.
		expect(press({ key: ",", code: "NumpadDecimal" }).keys).toEqual([]);
	});

	it("< держат: перемотка не чаще пяти раз в секунду, лишние повторы гаснут", () => {
		press({ key: ",", code: "Comma" });
		const again = press({ key: ",", code: "Comma", repeat: true });
		expect(again).toEqual({ keys: [], prevented: true });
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
		expect(press({ key: "E", code: "KeyE", shiftKey: true })).toEqual({
			keys: [],
			prevented: false,
		});
		expect(press({ key: "e", code: "KeyE", metaKey: true }).keys).toEqual([]);
		expect(press({ key: "j", code: "KeyJ" }).keys).toEqual([]);
	});

	it("в поле ввода не трогает", () => {
		const input = document.createElement("input");
		document.body.append(input);
		expect(
			press({ key: "Shift", code: "ShiftRight", shiftKey: true }, input).keys,
		).toEqual([]);
		expect(press({ key: "у", code: "KeyE" }, input)).toEqual({
			keys: [],
			prevented: false,
		});
		input.remove();
	});
});

describe("этап 35", () => {
	it("V — клавиша сайта", () => {
		expect(press({ key: "v", code: "KeyV" })).toEqual({
			keys: [],
			prevented: false,
		});
	});

	it("↑ держат — одно нажатие, повторы гасятся; ← повторяется, как раньше", () => {
		const up = { key: "ArrowUp", code: "ArrowUp" };
		expect(press(up).keys).toEqual(["ArrowUp"]);
		expect(press({ ...up, repeat: true })).toEqual({
			keys: [],
			prevented: true,
		});
		document.body.dispatchEvent(
			new KeyboardEvent("keyup", { bubbles: true, ...up }),
		);
		expect(press(up).keys).toEqual(["ArrowUp"]);
		const left = { key: "ArrowLeft", code: "ArrowLeft" };
		press(left);
		expect(press({ ...left, repeat: true }).keys).toEqual(["ArrowLeft"]);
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
