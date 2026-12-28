import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { UI_LANGS } from "../../src/core/i18n";
import { isLangCode } from "../../src/core/languages";
import {
	type Catalog,
	CHROME_LOCALES,
	CHROME_LOCALES_DIR,
	catalogLangs,
	checkCatalog,
	chromeLocaleDirs,
	chromeLocales,
	extract,
	readCatalog,
	sourceFiles,
} from "../../tools/i18n";

// Каталог строк интерфейса (этап 30a): код, `en.json` и каталоги языков сходятся.

const fromCode = extract(sourceFiles());
const en = readCatalog("en");

describe("каталог строк", () => {
	it("каждый t и plural в коде — с ключом-литералом", () => {
		expect(fromCode.problems).toEqual([]);
	});

	it("en.json собран из кода (npm run i18n)", () => {
		expect(en).toEqual(fromCode.catalog);
		expect(Object.keys(en).length).toBeGreaterThan(300);
	});

	it("файлы каталогов — только языки Words", () => {
		for (const lang of catalogLangs()) expect(isLangCode(lang)).toBe(true);
	});

	it.each(UI_LANGS.filter((lang) => lang !== "en"))(
		"%s: все ключи, ни одного лишнего, подстановки и формы целы",
		(lang) => {
			expect(checkCatalog(en, readCatalog(lang), lang)).toEqual([]);
		},
	);

	it("каждый язык интерфейса — с файлом каталога", () => {
		expect(catalogLangs()).toEqual(expect.arrayContaining([...UI_LANGS]));
	});

	it("файлы каталогов — стабильный формат npm run i18n: ключи по порядку, табы", () => {
		for (const lang of catalogLangs()) {
			const text = readFileSync(`public/locales/${lang}.json`, "utf8");
			const catalog = JSON.parse(text) as Catalog;
			expect(Object.keys(catalog)).toEqual(Object.keys(catalog).sort());
			expect(text).toBe(`${JSON.stringify(catalog, null, "\t")}\n`);
		}
	});
});

describe("_locales (30b)", () => {
	const onDisk = (dir: string) =>
		JSON.parse(
			readFileSync(`${CHROME_LOCALES_DIR}/${dir}/messages.json`, "utf8"),
		) as Record<string, { message: string }>;

	it("на диске — то, что собирает npm run i18n: en и папки каждого каталога", () => {
		const all = chromeLocales();
		expect(readdirSync(CHROME_LOCALES_DIR).sort()).toEqual(
			Object.keys(all).sort(),
		);
		for (const [dir, messages] of Object.entries(all))
			expect(onDisk(dir), dir).toEqual(messages);
		for (const lang of catalogLangs())
			for (const dir of chromeLocaleDirs(lang))
				expect(Object.keys(all)).toContain(dir);
	});

	it("папки _locales — только коды Chrome; pt → pt_BR и pt_PT, zh → zh_CN, nb → no, ka и kk — без папки", () => {
		for (const dir of readdirSync(CHROME_LOCALES_DIR))
			expect(CHROME_LOCALES as readonly string[], dir).toContain(dir);
		expect(chromeLocaleDirs("pt")).toEqual(["pt_BR", "pt_PT"]);
		expect(chromeLocaleDirs("zh")).toEqual(["zh_CN"]);
		expect(chromeLocaleDirs("nb")).toEqual(["no"]);
		expect(chromeLocaleDirs("ka")).toEqual([]);
		expect(chromeLocaleDirs("kk")).toEqual([]);
		expect(chromeLocaleDirs("de")).toEqual(["de"]);
	});

	it("каждое __MSG_ манифеста есть; описание — не длиннее 132 знаков (Chrome Web Store)", () => {
		const config = readFileSync("wxt.config.ts", "utf8");
		const used = [...config.matchAll(/__MSG_(\w+)__/g)].map((m) => m[1]);
		expect(used).toEqual(
			expect.arrayContaining(["extName", "extDescription", "collectAudio"]),
		);
		expect(config).toContain('default_locale: "en"');
		for (const [dir, messages] of Object.entries(chromeLocales())) {
			for (const name of used) expect(messages[name ?? ""], dir).toBeDefined();
			expect(
				[...(messages.extDescription?.message ?? "")].length,
				dir,
			).toBeLessThanOrEqual(132);
			// Название (п. 318): «Words EX» и пояснение на своём языке, не длиннее 75 знаков.
			const name = messages.extName?.message ?? "";
			expect(name, dir).toMatch(/^Words EX ?: \S/);
			expect([...name].length, dir).toBeLessThanOrEqual(75);
			if (dir !== "en")
				expect(name, dir).not.toBe(chromeLocales().en?.extName?.message);
		}
	});
});

describe("проверка каталога ловит ошибки", () => {
	const source: Catalog = {
		"Phrase {k} of {n}": "Phrase {k} of {n}",
		"{n} lines": { one: "{n} line", other: "{n} lines" },
		"{name} dictionary": "{name} dictionary",
	};

	it("дыра, лишний ключ, пустая строка", () => {
		const problems = checkCatalog(
			source,
			{
				"{n} lines": {
					one: "{n} фраза",
					few: "",
					many: "{n} фраз",
					other: "x",
				},
				"{name} dictionary": "Словарь ({lower})",
				Extra: "Лишнее",
			},
			"ru",
		);
		expect(problems).toEqual([
			"ru: нет «Phrase {k} of {n}»",
			"ru: «{n} lines [few]» — пусто",
			"ru: лишний ключ «Extra»",
		]);
	});

	it("потерянная подстановка и строка вместо форм", () => {
		const problems = checkCatalog(
			source,
			{
				"Phrase {k} of {n}": "Фраза из {n}",
				"{n} lines": "{n} фраз",
				"{name} dictionary": "Словарь",
			},
			"ru",
		);
		expect(problems).toEqual([
			"ru: «Phrase {k} of {n}» — подстановки n, нужны k,n",
			"ru: «{n} lines» — нужны формы множественного числа",
			"ru: «{name} dictionary» — подстановки (нет), нужны name",
		]);
	});

	it("формы — по категориям языка: у японского только other", () => {
		expect(
			checkCatalog(
				{ "{n} lines": { one: "{n} line", other: "{n} lines" } },
				{ "{n} lines": { other: "{n}行" } },
				"ja",
			),
		).toEqual([]);
		expect(
			checkCatalog(
				{ "{n} lines": { one: "{n} line", other: "{n} lines" } },
				{ "{n} lines": { one: "a", other: "b" } },
				"ar",
			),
		).toEqual([
			"ar: «{n} lines [zero]» — пусто",
			"ar: «{n} lines [two]» — пусто",
			"ar: «{n} lines [few]» — пусто",
			"ar: «{n} lines [many]» — пусто",
		]);
	});
});
