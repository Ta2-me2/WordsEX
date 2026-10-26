import { describe, expect, it } from "vitest";
import { parseJson3 } from "../../src/adapters/platforms/youtube/json3";
import edge from "../fixtures/json3-edge.json";

describe("parseJson3", () => {
	const cues = parseJson3(edge);

	it("склеивает сегменты, сохраняет строки и сортирует по началу", () => {
		expect(cues.map((c) => c.text)).toEqual([
			"Hello there.",
			"Out of order",
			"Two\nlines",
		]);
	});

	it("пропускает события без текста, нулевой длительности и aAppend", () => {
		expect(cues).toHaveLength(3);
	});

	it("считает endMs и нумерует id по порядку", () => {
		expect(cues[0]).toMatchObject({ id: "0", startMs: 1000, endMs: 3000 });
		expect(cues[2]).toMatchObject({ id: "2", startMs: 4000, endMs: 5500 });
	});

	it("не падает на мусоре", () => {
		expect(parseJson3(null)).toEqual([]);
		expect(parseJson3({})).toEqual([]);
	});
});
