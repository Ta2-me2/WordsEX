import { describe, expect, it } from "vitest";
import { blanks } from "../../src/core/practice/blanks";

const eight = ["red", "cats", "chase", "grey", "mice", "past", "old", "barns"];

describe("уровни", () => {
	it("All — все, Half — половина, Few — четверть", () => {
		expect(blanks(eight, "all", "k")).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
		expect(blanks(eight, "half", "k")).toHaveLength(4);
		expect(blanks(eight, "few", "k")).toHaveLength(2);
	});
	it("не меньше одного", () => {
		expect(blanks(["cats"], "half", "k")).toEqual([0]);
		expect(blanks(["cats"], "few", "k")).toEqual([0]);
		expect(blanks(["red", "cats"], "few", "k")).toHaveLength(1);
	});
	it("пустая фраза", () => {
		for (const level of ["all", "half", "few"] as const)
			expect(blanks([], level, "k")).toEqual([]);
	});
	it("служебные — только когда других не хватило", () => {
		expect(blanks(["the", "cats", "of", "town"], "half", "k")).toEqual([1, 3]);
		const picked = blanks(["I", "am", "in", "Rome"], "half", "k");
		expect(picked).toHaveLength(2);
		expect(picked).toContain(3);
	});
	it("выбор постоянный для строки и разный у разных", () => {
		expect(blanks(eight, "half", "k")).toEqual(blanks(eight, "half", "k"));
		const picks = new Set(
			Array.from({ length: 50 }, (_, i) =>
				blanks(eight, "half", `key ${i}`).join(),
			),
		);
		expect(picks.size).toBeGreaterThan(5);
	});
	it("по возрастанию, Few — часть Half", () => {
		const half = blanks(eight, "half", "k");
		expect(half).toEqual([...half].sort((a, b) => a - b));
		for (const i of blanks(eight, "few", "k")) expect(half).toContain(i);
	});
});
