import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DICT_LANGS, langKey } from "../../src/core/dictionary";
import { LANG_CODES, type LangCode } from "../../src/core/languages";
import {
	createLangCollector,
	formTarget,
	glossOf,
	type LangWiktEntry,
	LIMITS,
} from "../../tools/build-dictionary/langs";

const entries = (): LangWiktEntry[] =>
	readFileSync("tests/fixtures/kaikki-dicts.jsonl", "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));

const build = (
	langs: LangCode[] = ["ar", "de", "fi", "hr", "it", "nb", "ru", "sv", "tr"],
	list = entries(),
) => {
	const collector = createLangCollector(langs);
	for (const entry of list) collector.add(entry);
	return collector.finish();
};
const bundle = (lang: LangCode, list?: LangWiktEntry[]) => {
	const out = build(undefined, list).get(lang)?.bundle;
	if (!out) throw new Error(`нет словаря ${lang}`);
	return out;
};

describe("словари языков (Я5)", () => {
	it("языки со словарём — все языки Words, кроме английского (30, с ja, zh, th — Я9b)", () => {
		expect(DICT_LANGS).toEqual(LANG_CODES.filter((c) => c !== "en"));
		expect(DICT_LANGS).toHaveLength(30);
	});

	it("вид — как у английского: леммы по ключу и формы → леммы; чужой язык не попадает", () => {
		const result = build();
		expect([...result.keys()].sort()).toEqual(
			["ar", "de", "fi", "hr", "it", "nb", "ru", "sv", "tr"].sort(),
		);
		const de = bundle("de");
		expect(Object.keys(de.lemmas)).toEqual([
			"essen",
			"gehen",
			"haus",
			"joghurt",
		]);
		expect(de.forms).toEqual({
			ging: ["gehen"],
			hauses: ["haus"],
			häuser: ["haus"],
		});
	});

	it("формы: не берёт уменьшительные, устаревшие, служебные строки, описательные, устаревшие написания и вспомогательный глагол", () => {
		const { forms } = bundle("de");
		for (const form of [
			"häuschen",
			"hauß",
			"de-ndecl",
			"ist gegangen",
			"daß",
			"sein",
		])
			expect(forms[form]).toBeUndefined();
	});

	it("форма, пришедшая раньше леммы, не теряется", () => {
		const list = entries();
		const ging = list.find((e) => e.word === "ging") as LangWiktEntry;
		const gehen = list.find((e) => e.word === "gehen") as LangWiktEntry;
		const rest = list.filter((e) => e !== ging && e !== gehen);
		expect(bundle("de", [ging, ...rest, gehen]).forms.ging).toEqual(["gehen"]);
	});

	it("статья: написание, род, IPA, части речи; русские слова — у первого значения, по частоте", () => {
		const { lemmas } = bundle("de");
		expect(lemmas.haus).toEqual({
			head: "Haus",
			g: "n",
			ipa: "/haʊ̯s/",
			pos: ["noun", "name"],
			senses: [
				{
					pos: "noun",
					gloss: "house, building",
					ru: ["дом", "жилище", "здание"],
				},
				{ pos: "name", gloss: "a municipality of Styria, Austria", ru: [] },
				{ pos: "noun", gloss: "home (in various phrases)", ru: [] },
			],
		});
		// Род из нескольких: der/das Joghurt.
		expect(lemmas.joghurt?.g).toBe("m/n");
		// `essen` и `Essen` — один ключ, написания разные: написания нет.
		expect(lemmas.essen?.head).toBeUndefined();
		expect(lemmas.essen?.g).toBe("n");
		// «Go» латиницей из таблицы `go` отсеян, «идти» из `walk` — остался.
		expect(lemmas.gehen?.senses[0]?.ru).toEqual(["идти"]);
		expect(lemmas.gehen?.head).toBeUndefined();
	});

	it("род — у общего рода шведского, без рода — поля нет", () => {
		expect(bundle("sv").lemmas.bok?.g).toBe("c");
		expect(bundle("fi").lemmas.talo?.g).toBeUndefined();
	});

	it("значение: заголовок `book:` впереди подзначения, длинное обрезано, устаревшее уступает", () => {
		expect(bundle("sv").lemmas.bok?.senses[0]?.gloss).toBe(
			"book: collection of sheets of paper",
		);
		const parlare = bundle("it").lemmas.parlare;
		expect(parlare?.senses).toHaveLength(LIMITS.senses);
		expect(parlare?.senses.map((s) => s.gloss.slice(0, 12))).toEqual([
			"to talk",
			"speech",
			"to speak",
			"to say somet",
		]);
		const long = parlare?.senses[3]?.gloss ?? "";
		expect(long.length).toBeLessThanOrEqual(LIMITS.gloss);
		expect(long.endsWith("…")).toBe(true);
		expect(glossOf(["one", "two"])).toBe("two");
		expect(glossOf([])).toBe("");
	});

	it("неправильная форма: цель «form of» без хвоста разбора (`ho` → avere)", () => {
		expect(formTarget("avere and")).toBe("avere");
		expect(formTarget("essere or")).toBe("essere");
		expect(bundle("it").forms.ho).toEqual(["avere"]);
	});

	it("слитная форма (`della` — «di la») — статья со своим значением, а не вариант", () => {
		const italian = bundle("it");
		expect(italian.lemmas.della?.senses[0]?.gloss).toBe(
			"contraction of di la; of the, from the",
		);
		expect(italian.forms.della).toBeUndefined();
	});

	it("цепочка форм — на шаг дальше: `tus` → tu → tuyo", () => {
		const italian = bundle("it");
		expect(italian.forms.tu).toEqual(["tuyo"]);
		expect(italian.forms.tus).toEqual(["tuyo"]);
	});

	it("финский и турецкий: притяжательные формы не попадают, у финского — и редкие наклонения", () => {
		expect(bundle("fi").forms).toEqual({
			taloisi: ["talo"],
			talossa: ["talo"],
			talot: ["talo"],
		});
		expect(bundle("tr").forms).toEqual({ evler: ["ev"] });
	});

	it("русский: формы с ударением — ключ без него, романизация не форма, русских слов через английский нет", () => {
		const ru = bundle("ru");
		expect(ru.forms).toEqual({ дома: ["дом"] });
		expect(ru.lemmas.дом?.g).toBe("m");
		expect(ru.lemmas.дом?.senses[0]?.ru).toEqual([]);
	});

	it("арабский: огласовки сняты у форм и переводов, род — из канонической формы", () => {
		const ar = bundle("ar");
		expect(ar.forms).toEqual({ كتب: ["كتاب"] });
		expect(ar.lemmas.كتاب?.g).toBe("m");
		expect(ar.lemmas.بيت?.senses[0]?.ru).toEqual(["дом", "жилище"]);
	});

	it("хорватский — из `sh` латиницей: кириллица отброшена, тоны сняты, `ć` осталась", () => {
		const hr = bundle("hr");
		expect(Object.keys(hr.lemmas)).toEqual(["kuća"]);
		expect(hr.forms).toEqual({ kuće: ["kuća"] });
		expect(hr.lemmas.kuća?.senses[0]?.ru).toEqual(["дом", "жилище"]);
	});

	it("норвежский: переводы `nb` и `no` одной группы считаются один раз", () => {
		expect(bundle("nb").lemmas.hus?.senses[0]?.ru).toEqual(["дом", "жилище"]);
	});

	it("лемма без русских слов — редкая: одно значение, без форм и IPA", () => {
		const de = bundle("de");
		expect(de.lemmas.essen?.senses).toEqual([
			{ pos: "verb", gloss: "to eat", ru: [] },
		]);
		expect(de.forms.aß).toBeUndefined();
		expect(de.lemmas.essen?.ipa).toBeUndefined();
		expect(de.lemmas.haus?.senses).toHaveLength(3);
	});

	it("сводка по языку", () => {
		expect(build().get("de")?.stats).toEqual({
			lemmas: 4,
			forms: 3,
			ipa: 0.25,
			ru: 0.5,
			gender: 1,
		});
	});
});

describe("ключ по языку", () => {
	it("английский и языки без особых знаков — ровно `dictKey`", () => {
		expect(langKey("en", "Don’t")).toBe("don't");
		expect(langKey("de", "Häuser")).toBe("häuser");
		expect(langKey("fr", "Été")).toBe("été");
	});

	it("ударения у ru, uk, kk сняты, `ё` и `й` — буквы", () => {
		expect(langKey("ru", "До́ма")).toBe("дома");
		expect(langKey("ru", "ещё")).toBe("ещё");
		expect(langKey("ru", "мой")).toBe("мой");
		expect(langKey("uk", "ї́жа")).toBe("їжа");
	});

	it("огласовки арабского и никуд иврита сняты", () => {
		expect(langKey("ar", "كِتَابٌ")).toBe("كتاب");
		expect(langKey("he", "בַּיִת")).toBe("בית");
	});

	it("хорватский: тоны и долгота сняты, `ć`, `č`, `š`, `ž` остались", () => {
		expect(langKey("hr", "kȕća")).toBe("kuća");
		expect(langKey("hr", "kòmora")).toBe("komora");
		expect(langKey("hr", "čȁšā")).toBe("čaša");
		expect(langKey("hr", "žéna")).toBe("žena");
	});
});
