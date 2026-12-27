import { describe, expect, it } from "vitest";
import {
	fitWidth,
	MAX_LINES,
	type Plate,
	type PlateWidth,
} from "../../src/core/overlay/fit";

/**
 * Плашка без браузера: тексты — слова по `word` px, перенос по словам. `base` — ширина по стилям,
 * `most` — потолок. Как в браузере, «по тексту» не шире самой длинной строки без переноса.
 */
function plateOf(
	texts: number[][],
	{ base, most, own = false }: { base: number; most: number; own?: boolean },
) {
	const natural = Math.max(...texts.map((t) => t.reduce((a, b) => a + b, 0)));
	let width = 0;
	const asked: PlateWidth[] = [];
	const rowsAt = (text: number[]) => {
		let rows = 1;
		let line = 0;
		for (const word of text) {
			if (line && line + word > width) {
				rows++;
				line = 0;
			}
			line += word;
		}
		return rows;
	};
	const plate: Plate = {
		rows(to) {
			asked.push(to);
			width =
				to === "base"
					? own
						? base
						: Math.min(base, natural)
					: to === "most"
						? Math.max(most, own ? base : 0)
						: to;
			return texts.map(rowsAt);
		},
		width: () => width,
	};
	return { plate, asked, rows: (to: PlateWidth) => plate.rows(to) };
}
const words = (n: number, px = 50) => Array.from({ length: n }, () => px);

describe("fitWidth: плашка не выше двух строк", () => {
	it("одна строка — как в стилях, без подбора", () => {
		const { plate, asked } = plateOf([words(5)], { base: 680, most: 1040 });
		expect(fitWidth(plate, false)).toBe("base");
		expect(asked).toEqual(["base"]);
	});

	it("четыре строки — самая узкая ширина, при которой их две", () => {
		const { plate, rows } = plateOf([words(36)], { base: 500, most: 1040 });
		const fit = fitWidth(plate, false);
		expect(rows("base")).toEqual([4]);
		// 18 слов по 50 px в строке.
		expect(fit).toBeGreaterThanOrEqual(900);
		expect(fit).toBeLessThanOrEqual(903);
		expect(rows(fit)).toEqual([MAX_LINES]);
	});

	it("две строки, вторая — одно слово: плашка сужается, строки ровные", () => {
		const { plate, rows } = plateOf([words(14)], { base: 680, most: 1040 });
		const fit = fitWidth(plate, false);
		expect(fit).toBeGreaterThanOrEqual(350);
		expect(fit).toBeLessThanOrEqual(353);
		expect(rows(fit)).toEqual([2]);
	});

	it("у́же нельзя — ширина по стилям, а не число: округление не перенесёт слово", () => {
		const stub = (rows: (to: PlateWidth) => number): Plate => {
			let width = 0;
			return {
				rows(to) {
					width = to === "base" ? 680.34375 : to === "most" ? 1000.5 : to;
					return [rows(to)];
				},
				width: () => width,
			};
		};
		// Две готовые строки: плашка и так по самой длинной.
		expect(
			fitWidth(
				stub((to) => (to === "base" ? 2 : 3)),
				false,
			),
		).toBe("base");
		// Две строки — только у самой широкой.
		expect(
			fitWidth(
				stub((to) => (to === "base" ? 4 : to === "most" ? 2 : 3)),
				false,
			),
		).toBe("most");
	});

	it("две строки не выходят и у самой широкой — столько, сколько выйдет", () => {
		const { plate, rows } = plateOf([words(50)], { base: 500, most: 1000 });
		const fit = fitWidth(plate, false);
		expect(rows("most")).toEqual([3]);
		expect(rows(fit)).toEqual([3]);
		expect(fit).toBeLessThan(1000);
	});

	it("шире не помогает (у края) — ширина прежняя, строк не больше", () => {
		const { plate, rows } = plateOf([words(30)], { base: 500, most: 500 });
		expect(fitWidth(plate, false)).toBe("base");
		expect(rows("base")).toEqual([3]);
	});

	it("длинный перевод расширяет плашку; реплика в две строки третьей не получает", () => {
		const { plate, rows } = plateOf([words(14), words(36)], {
			base: 500,
			most: 1040,
		});
		const fit = fitWidth(plate, false);
		expect(rows("base")).toEqual([2, 4]);
		expect(rows(fit)).toEqual([1, 2]);
	});

	it("своя ширина: хватает двух строк — не трогаем; не хватает — шире неё, не у́же", () => {
		const short = plateOf([words(14)], { base: 400, most: 1040, own: true });
		expect(fitWidth(short.plate, true)).toBe("base");
		const long = plateOf([words(24)], { base: 400, most: 1040, own: true });
		const fit = fitWidth(long.plate, true);
		expect(fit).toBeGreaterThanOrEqual(600);
		expect(fit).toBeLessThanOrEqual(603);
		expect(long.rows(fit)).toEqual([2]);
	});

	it("подбор короткий: не больше дюжины замеров", () => {
		const { plate, asked } = plateOf([words(50)], { base: 700, most: 1900 });
		fitWidth(plate, false);
		expect(asked.length).toBeLessThanOrEqual(12);
	});
});
