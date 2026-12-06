// Словари 27 языков в расширении (Я5a): все на месте, meta верна, бюджет размера соблюдён.
// Собирает `npm run dictionary`; тест читает только готовые файлы.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
	DICT_LANGS,
	type DictBundle,
	type DictMeta,
} from "../../src/core/dictionary";

const DIR = "public/dictionaries";
const MB = 1024 * 1024;
const meta = (file: string) =>
	JSON.parse(readFileSync(file, "utf8")) as DictMeta;

describe("словари языков в расширении", () => {
	it("по паре файлов на каждый из 27 языков, лишних нет", () => {
		const expected = DICT_LANGS.flatMap((lang) => [
			`${lang}.json.gz`,
			`${lang}.meta.json`,
		]).sort();
		expect(readdirSync(DIR).sort()).toEqual(expected);
	});

	it("meta совпадает с файлом; язык ≤ 8 МБ, всё с английским ≤ 70 МБ", () => {
		let total = statSync("public/dictionary.json.gz").size;
		for (const lang of DICT_LANGS) {
			const m = meta(join(DIR, `${lang}.meta.json`));
			const bytes = statSync(join(DIR, `${lang}.json.gz`)).size;
			expect(m.bytes, lang).toBe(bytes);
			expect(bytes, lang).toBeLessThanOrEqual(8 * MB);
			expect(m.lemmas, lang).toBeGreaterThan(5_000);
			total += bytes;
		}
		expect(total).toBeLessThanOrEqual(70 * MB);
	});

	it("английский словарь — прежний (этап 13)", () => {
		expect(meta("public/dictionary.meta.json").version).toBe("df92dc1bf765");
	});

	it("немецкий на настоящих данных: Haus — написание, род, IPA, русское слово, формы", () => {
		const de = JSON.parse(
			gunzipSync(readFileSync(join(DIR, "de.json.gz"))).toString(),
		) as DictBundle;
		const haus = de.lemmas.haus;
		expect(haus?.head).toBe("Haus");
		expect(haus?.g).toBe("n");
		expect(haus?.ipa).toBeTruthy();
		expect(haus?.senses[0]?.ru).toContain("дом");
		expect(de.forms.häuser).toContain("haus");
		expect(de.forms.ging).toContain("gehen");
	});
});
