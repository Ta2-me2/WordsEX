// Словари 30 языков в расширении (Я5a, ja, zh, th — Я9b): все на месте, meta верна, бюджет соблюдён.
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
	it("по паре файлов на каждый из 30 языков, лишних нет", () => {
		expect(DICT_LANGS).toHaveLength(30);
		const expected = DICT_LANGS.flatMap((lang) => [
			`${lang}.json.gz`,
			`${lang}.meta.json`,
		]).sort();
		expect(readdirSync(DIR).sort()).toEqual(expected);
	});

	it("meta совпадает с файлом; язык ≤ 8 МБ, всё с английским ≤ 85 МБ (п. 290)", () => {
		let total = statSync("public/dictionary.json.gz").size;
		for (const lang of DICT_LANGS) {
			const m = meta(join(DIR, `${lang}.meta.json`));
			const bytes = statSync(join(DIR, `${lang}.json.gz`)).size;
			expect(m.bytes, lang).toBe(bytes);
			expect(bytes, lang).toBeLessThanOrEqual(8 * MB);
			expect(m.lemmas, lang).toBeGreaterThan(5_000);
			total += bytes;
		}
		expect(total).toBeLessThanOrEqual(85 * MB);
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

	const bundleOf = (lang: string) =>
		JSON.parse(
			gunzipSync(readFileSync(join(DIR, `${lang}.json.gz`))).toString(),
		) as DictBundle;

	it("японский на настоящих данных: 飲む — чтение, русское слово; 飲みました и のむ ведут к нему", () => {
		const ja = bundleOf("ja");
		const nomu = ja.lemmas["飲む"];
		expect(nomu?.read).toBe("のむ");
		expect(nomu?.senses[0]?.ru).toContain("пить");
		expect(ja.forms["飲みました"]).toContain("飲む");
		expect(ja.forms["のむ"]).toContain("飲む");
		expect(ja.lemmas["天気"]?.read).toBe("てんき");
		expect(ja.lemmas["天気"]?.senses[0]?.ru.length).toBeGreaterThan(0);
	});

	it("китайский на настоящих данных: 學習 — упрощённая запись, пиньинь, русское слово; 学习 ведёт к нему", () => {
		const zh = bundleOf("zh");
		const xuexi = zh.lemmas["學習"];
		expect(xuexi?.simp).toBe("学习");
		expect(xuexi?.read).toBe("xuéxí");
		expect(xuexi?.senses.flatMap((s) => s.ru).length).toBeGreaterThan(0);
		expect(zh.forms["学习"]).toContain("學習");
	});

	it("тайский на настоящих данных: ดื่ม — IPA и русское слово", () => {
		const th = bundleOf("th");
		expect(th.lemmas["ดื่ม"]?.ipa).toBeTruthy();
		expect(th.lemmas["ดื่ม"]?.senses[0]?.ru).toContain("пить");
	});
});
