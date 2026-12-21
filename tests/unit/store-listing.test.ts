import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Тексты карточки Chrome Web Store (этап 31, DECISIONS п. 302): по одному на каждую папку
// `_locales` — те же коды, что у магазина.
const LISTING = "store/listing";
const codes = readdirSync(LISTING)
	.filter((f) => f.endsWith(".txt"))
	.map((f) => f.replace(/\.txt$/, ""))
	.sort();
const read = (code: string) => readFileSync(`${LISTING}/${code}.txt`, "utf8");

describe("тексты карточки магазина", () => {
	it("языки — ровно папки _locales", () => {
		expect(codes).toEqual(readdirSync("public/_locales").sort());
	});

	it.each(codes)(
		"%s: лимит 16 000, имена и клавиша на месте, без меток направления",
		(code) => {
			const text = read(code);
			expect(text.length).toBeLessThan(16_000);
			for (const name of [
				"Words EX",
				"YouTube",
				"Netflix",
				"Gemini",
				"Claude",
				"Words",
				"←",
				".srt",
			])
				expect(text, name).toContain(name);
			expect(text).not.toMatch(/[\u200e\u200f\u202a-\u202e]/);
			// Столько же пунктов, сколько в английском образце.
			expect(text.split("\n").filter((l) => l.startsWith("• "))).toHaveLength(
				read("en")
					.split("\n")
					.filter((l) => l.startsWith("• ")).length,
			);
		},
	);
});
