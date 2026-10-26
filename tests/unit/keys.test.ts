// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { listenKeys } from "../../src/core/keys";
import type { NavKey } from "../../src/core/navigation";

const got: NavKey[] = [];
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

	it("стрелки и Пробел — по key", () => {
		expect(press({ key: "ArrowLeft", code: "ArrowLeft" }).keys).toEqual([
			"ArrowLeft",
		]);
		expect(press({ key: " ", code: "Space" }).keys).toEqual(["Space"]);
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
		expect(press({ key: "р", code: "KeyH" }, input)).toEqual({
			keys: [],
			prevented: false,
		});
		input.remove();
	});
});
