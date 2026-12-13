import { describe, expect, it } from "vitest";
import { blanks } from "../../src/core/practice/blanks";
import { wordsOf } from "../../src/core/practice/marking";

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
	it("только из разрешённых, доля — от них", () => {
		const words = ["ooh", "cats", "ooh", "grey", "ooh", "mice"];
		expect(blanks(words, "all", "k", [1, 3, 5])).toEqual([1, 3, 5]);
		for (const i of blanks(words, "half", "k", [1, 3, 5]))
			expect([1, 3, 5]).toContain(i);
		expect(blanks(words, "few", "k", [1, 3, 5])).toHaveLength(1);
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

describe("служебные слова языка фразы (Я8a)", () => {
	it("немецкий: сначала не артикли и не местоимения", () => {
		const words = ["Der", "Hund", "sieht", "die", "Katze", "im", "Garten"];
		const content = [1, 2, 4, 6];
		for (const key of ["a", "b", "c", "d", "e"]) {
			const few = blanks(words, "few", key, undefined, "de");
			expect(few).toHaveLength(2);
			for (const i of few) expect(content).toContain(i);
		}
	});
	it("испанский: артикли el, la — служебные; английский список тут ни при чём", () => {
		const words = ["El", "perro", "y", "la", "casa"];
		expect(blanks(words, "half", "k", undefined, "es")).toEqual([1, 2, 4]);
		// По-английски «la» и «el» не служебные: могли бы выпасть.
		const asEnglish = new Set(
			Array.from({ length: 30 }, (_, i) =>
				blanks(words, "half", `k${i}`).join(),
			),
		);
		expect(asEnglish.size).toBeGreaterThan(1);
	});
});

describe("японская и китайская фраза (Я9c)", () => {
	it("Few — сначала не частицы: служебные слова Я9b спрашиваются последними", () => {
		const words = wordsOf("日本語を勉強しています。");
		for (const key of ["a", "b", "c", "d", "e"]) {
			const asked = blanks(words, "few", key, undefined, "ja");
			expect(asked).toHaveLength(1);
			expect(words[asked[0] ?? -1], key).not.toBe("を");
		}
		const zh = wordsOf("你吃饭了吗？");
		for (const key of ["a", "b", "c"]) {
			const asked = blanks(zh, "few", key, undefined, "zh");
			expect(asked.map((i) => zh[i])).toEqual(["吃饭"]);
		}
	});
});
