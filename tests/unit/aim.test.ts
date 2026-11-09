import { describe, expect, it } from "vitest";
import { aimsAt, inTriangle } from "../../src/core/overlay/aim";

// Попап над словом: x 100–200, низ на y = 100. Слова — ниже, y ≈ 110–140.
const POP = { left: 100, right: 200, top: 0, bottom: 100 };

describe("мышь целится в попап", () => {
	it("треугольник", () => {
		const a = { x: 0, y: 0 };
		const b = { x: 10, y: 0 };
		const c = { x: 0, y: 10 };
		expect(inTriangle({ x: 2, y: 2 }, a, b, c)).toBe(true);
		expect(inTriangle({ x: 8, y: 8 }, a, b, c)).toBe(false);
	});

	it("вверх и наискосок к попапу — целится", () => {
		expect(aimsAt({ x: 150, y: 140 }, { x: 150, y: 120 }, POP)).toBe(true);
		expect(aimsAt({ x: 150, y: 140 }, { x: 135, y: 125 }, POP)).toBe(true);
	});

	it("вбок по строке и вниз — не целится; на месте — тоже", () => {
		expect(aimsAt({ x: 150, y: 130 }, { x: 110, y: 130 }, POP)).toBe(false);
		expect(aimsAt({ x: 150, y: 120 }, { x: 150, y: 140 }, POP)).toBe(false);
		expect(aimsAt({ x: 150, y: 130 }, { x: 150, y: 130 }, POP)).toBe(false);
	});

	it("попап под словами (плашка вверху) — ближний край верхний", () => {
		const below = { left: 100, right: 200, top: 100, bottom: 200 };
		expect(aimsAt({ x: 150, y: 60 }, { x: 150, y: 80 }, below, true)).toBe(
			true,
		);
		expect(aimsAt({ x: 150, y: 80 }, { x: 150, y: 60 }, below, true)).toBe(
			false,
		);
	});
});
