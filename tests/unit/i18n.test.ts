import { afterEach, describe, expect, it } from "vitest";
import { wordStatus } from "../../src/core/collection";
import { costLine, subtitlesText } from "../../src/core/episode-status";
import {
	intlLang,
	loadUiLang,
	localDecimal,
	plural,
	registerCatalog,
	t,
	UI_LANGS,
	uiLang,
	uiLangOf,
} from "../../src/core/i18n";
import {
	langName,
	langNameInline,
	langOfCode,
	selfName,
} from "../../src/core/languages";
import { PSEUDO } from "../../src/core/pseudo";
import { costText } from "../../src/core/translation";

afterEach(() => {
	uiLang.value = "en";
});

describe("язык интерфейса", () => {
	it("по умолчанию английский, ru — из каталога", () => {
		expect(t("Save")).toBe("Save");
		uiLang.value = "ru";
		expect(t("Save")).toBe("Сохранить");
	});

	it("подстановки по имени; нет в каталоге — английский ключ", () => {
		expect(t("Phrase {k} of {n}", { k: 2, n: 9 })).toBe("Phrase 2 of 9");
		uiLang.value = "ru";
		expect(t("Phrase {k} of {n}", { k: 2, n: 9 })).toBe("Фраза 2 из 9");
		expect(t("No such key {x}", { x: 1 })).toBe("No such key 1");
		expect(t("{a} and {b}", { a: 1 })).toBe("1 and {b}");
	});

	it("контекст после | не виден, но различает переводы", () => {
		expect(t("Stop|exit")).toBe("Stop");
		uiLang.value = "ru";
		expect(t("Stop|exit")).toBe("Выйти");
		expect(t("Stop")).toBe("Остановить");
	});

	it("склонения по Intl.PluralRules: en — one/other, ru — one/few/many", () => {
		const n = (k: number) => plural(k, "{n} line", "{n} lines");
		expect([n(1), n(2), n(5)]).toEqual(["1 line", "2 lines", "5 lines"]);
		uiLang.value = "ru";
		expect([n(1), n(3), n(11), n(21), n(25)]).toEqual([
			"1 фраза",
			"3 фразы",
			"11 фраз",
			"21 фраза",
			"25 фраз",
		]);
	});

	it("склонения языков с другими категориями: ar — шесть, ja — одна", () => {
		registerCatalog("ar", {
			"{n} lines": {
				zero: "z{n}",
				one: "o{n}",
				two: "t{n}",
				few: "f{n}",
				many: "m{n}",
				other: "x{n}",
			},
		});
		registerCatalog("ja", { "{n} lines": { other: "{n}行" } });
		const n = (k: number) => plural(k, "{n} line", "{n} lines");
		uiLang.value = "ar";
		expect([n(0), n(1), n(2), n(3), n(11), n(100)]).toEqual([
			"z0",
			"o1",
			"t2",
			"f3",
			"m11",
			"x100",
		]);
		uiLang.value = "ja";
		expect([n(1), n(5)]).toEqual(["1行", "5行"]);
	});

	it("язык по умолчанию — браузера, если у него есть каталог; иначе английский", () => {
		expect(uiLangOf(undefined, "ru-RU")).toBe("ru");
		expect(uiLangOf(undefined, "ru")).toBe("ru");
		expect(uiLangOf(undefined, "fa-IR")).toBe("en");
		expect(uiLangOf(undefined, undefined)).toBe("en");
		// С 30c-1 у немецкого, португальского и норвежского каталоги есть; коды Chrome сводятся к языкам Words.
		expect(uiLangOf(undefined, "de-DE")).toBe("de");
		expect(uiLangOf(undefined, "pt-BR")).toBe("pt");
		expect(uiLangOf(undefined, "no")).toBe("nb");
		// С 30c-2 — все 31 язык Words: zh-TW сводится к zh, iw — нет такого кода у Words.
		expect(uiLangOf(undefined, "ja-JP")).toBe("ja");
		expect(uiLangOf(undefined, "zh-TW")).toBe("zh");
		expect(UI_LANGS).toHaveLength(31);
		expect(langOfCode("pt-BR")).toBe("pt");
		expect(langOfCode("nb-NO")).toBe("nb");
		expect(langOfCode("no")).toBe("nb");
		expect(langOfCode("zh-TW")).toBe("zh");
		expect(langOfCode("iw")).toBe("he");
	});

	it("сохранённый язык важнее языка браузера; неизвестный сохранённый — как нет", () => {
		expect(uiLangOf("en", "ru-RU")).toBe("en");
		expect(uiLangOf("ru", "en-US")).toBe("ru");
		expect(uiLangOf("xx", "ru-RU")).toBe("ru");
		expect(uiLangOf("fa", "en-US")).toBe("en");
	});

	it("язык сменяется только с загруженным каталогом", async () => {
		const loads: string[] = [];
		let saved: unknown = "ru";
		let changed = () => {};
		const store = { get: async () => saved, set: async () => {} };
		await loadUiLang(
			store,
			(cb) => {
				changed = cb;
			},
			{
				load: async (lang) => {
					loads.push(lang);
					throw new Error("нет файла");
				},
			},
		);
		// ru зарегистрирован заранее — без загрузки.
		expect(uiLang.value).toBe("ru");
		expect(loads).toEqual([]);
		saved = "en";
		changed();
		await new Promise((r) => setTimeout(r));
		expect(uiLang.value).toBe("en");
	});

	it("псевдоязык: латиница с диакритикой, длиннее, в скобках; подстановки целы", () => {
		uiLang.value = PSEUDO;
		const text = t("Phrase {k} of {n}", { k: 2, n: 9 });
		expect(text).toMatch(/^⟦Þĥřåšé 2 öƒ 9( ·)+⟧$/);
		expect(text.length).toBeGreaterThan("Phrase 2 of 9".length * 1.3);
		expect(plural(1, "{n} line", "{n} lines")).toMatch(/^⟦1 ľîñé/);
		expect(langName("de", PSEUDO)).toMatch(/^⟦Ĝéřɱåñ/);
		expect(selfName(PSEUDO)).not.toMatch(/[A-Za-z]/);
	});

	it("десятичный разделитель и числа — по языку интерфейса", () => {
		expect(localDecimal("0.0123")).toBe("0.0123");
		expect((1234).toLocaleString(intlLang())).toBe("1,234");
		uiLang.value = "ru";
		expect(localDecimal("0.0123")).toBe("0,0123");
		uiLang.value = PSEUDO;
		expect(intlLang()).toBe("en");
	});

	it("свои имена языков для списка «Interface»", () => {
		expect(selfName("en")).toBe("English");
		expect(selfName("ru")).toBe("Русский");
		expect(selfName("de")).toBe("Deutsch");
		expect(selfName("ja")).toBe("日本語");
		expect(langNameInline("de", "ru")).toBe("немецкий");
		expect(langName("de", "ru")).toBe("Немецкий");
	});

	it("надписи панели по-английски", () => {
		expect(wordStatus({ sentDeck: "D" })).toBe("in Words");
		expect(costText({ tokens: 37_000, usd: 0.02 })).toBe(
			"≈ 37K tokens, ≈ $0.02",
		);
		expect(costText({ tokens: 40_000 })).toBe("≈ 40K tokens");
		expect(
			costLine({
				requests: 2,
				tokensIn: 1200,
				tokensOut: 300,
				costUsd: 0.0123,
			}),
		).toBe("2 requests: in 1,200, out 300 tokens, ≈ $0.0123");
		expect(
			subtitlesText({
				enabled: true,
				subtitles: {
					kind: "track",
					videoKey: "youtube:v",
					trackKey: "youtube:v:en",
					cues: 1,
				},
				translation: { kind: "checking" },
				translated: 0,
				fallback: 0,
			}),
		).toBe("1 line, en");
	});

	it("сохранённый язык и его смена на лету", async () => {
		let saved: unknown = "ru";
		let changed = () => {};
		loadUiLang({ get: async () => saved, set: async () => {} }, (cb) => {
			changed = cb;
		});
		await Promise.resolve();
		await Promise.resolve();
		expect(uiLang.value).toBe("ru");
		saved = "de";
		changed();
		await Promise.resolve();
		await Promise.resolve();
		expect(uiLang.value).toBe("de");
		// Не язык интерфейса — английский.
		saved = "fa";
		changed();
		await Promise.resolve();
		await Promise.resolve();
		expect(uiLang.value).toBe("en");
	});
});
