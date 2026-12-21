import { existsSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FLAG_COUNTRY, flagPath } from "../../src/core/flags";
import { LANG_CODES } from "../../src/core/languages";

// Флаги языков (этап 30b): SVG в расширении, страна — как первый флаг языка в Words.

const WORDS_CATALOG = "../Words/Words/Model/LanguageCatalog.swift";

/** 🇬🇧 → `gb`: два региональных символа — буквы кода страны. */
const countryOf = (emoji: string) =>
	[...emoji]
		.map((ch) => String.fromCharCode((ch.codePointAt(0) ?? 0) - 0x1f1e6 + 97))
		.join("");

describe("флаги языков", () => {
	it("у каждого из 31 языка — файл флага", () => {
		expect(Object.keys(FLAG_COUNTRY).sort()).toEqual([...LANG_CODES].sort());
		for (const code of LANG_CODES)
			expect(existsSync(`public${flagPath(code)}`), code).toBe(true);
	});

	it("флаги — SVG без скриптов и внешних ссылок, не тяжелее 100 КБ; лицензия рядом", () => {
		for (const code of LANG_CODES) {
			const path = `public${flagPath(code)}`;
			const svg = readFileSync(path, "utf8");
			expect(svg.startsWith("<svg"), path).toBe(true);
			expect(svg).not.toMatch(/<script|on\w+=|href="(?!#)/i);
			expect(statSync(path).size, path).toBeLessThan(100_000);
		}
		expect(readFileSync("public/flags/LICENSE.txt", "utf8")).toContain(
			"MIT License",
		);
	});

	it.skipIf(!existsSync(WORDS_CATALOG))(
		"страна — первая из LanguageCatalog.flags в Words",
		() => {
			const swift = readFileSync(WORDS_CATALOG, "utf8");
			for (const code of LANG_CODES) {
				const match = new RegExp(
					String.raw`case "${code}"[^:]*: \["([^"]+)"`,
				).exec(swift);
				expect(match, code).not.toBeNull();
				expect(FLAG_COUNTRY[code], code).toBe(countryOf(match?.[1] ?? ""));
			}
		},
	);
});
