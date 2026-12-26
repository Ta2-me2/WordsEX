import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DICT_LANGS, langKey } from "../../src/core/dictionary";
import { LANG_CODES, type LangCode } from "../../src/core/languages";
import {
	byFrequency,
	createLangCollector,
	formTarget,
	glossOf,
	type LangWiktEntry,
	LIMITS,
	senseScore,
	sensesWithRu,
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

describe("русские слова — к своему значению (этап 32)", () => {
	const senses = (...glosses: string[]) =>
		glosses.map((gloss) => ({ pos: "noun", gloss }));
	const link = (en: string, ru: string[], sense = "") => ({ en, sense, ru });

	it("связь идёт к значению, где названо английское слово, а не к первому", () => {
		const out = sensesWithRu(
			senses("nail, peg, spike", "pond"),
			[link("pond", ["пруд", "водоём"]), link("nail", ["гвоздь"])],
			4,
		);
		expect(out.map((s) => s.ru)).toEqual([["гвоздь"], ["пруд", "водоём"]]);
	});

	it("грубое — только если грубо первое значение", () => {
		const rude = link("cock", ["хуй", "хер"], "penis");
		expect(
			sensesWithRu(
				senses("bird", "cock (penis)"),
				[rude, link("bird", ["птица"])],
				4,
			).map((s) => s.ru),
		).toEqual([["птица"], []]);
		// Своего значения у связи нет, а значений несколько — не первому.
		expect(
			sensesWithRu(senses("tail", "end"), [rude], 4).flatMap((s) => s.ru),
		).toEqual([]);
		expect(sensesWithRu(senses("cock"), [rude], 4)[0]?.ru).toEqual([
			"хуй",
			"хер",
		]);
	});

	it("ни одна связь не подошла — слова первому значению, как раньше", () => {
		expect(
			sensesWithRu(senses("existence", "life"), [link("be", ["быть"])], 4).map(
				(s) => s.ru,
			),
		).toEqual([["быть"], []]);
	});

	it("главное слово без своего значения (`dia` — «period of 24 hours») — первому; случайное — никуда", () => {
		const out = sensesWithRu(
			senses("period between sunrise and sunset", "daytime"),
			[
				link("day", ["день", "сутки"], "24 hours"),
				link("day", ["день"], "not night"),
				link("daytime", ["светлое время"]),
				link("pond", ["пруд"]),
			],
			4,
		);
		expect(out.map((s) => s.ru)).toEqual([["день"], ["светлое время"]]);
	});

	it("предлог внутри значения: `auf` — «[with dative] on», а не только «open»", () => {
		const out = sensesWithRu(
			senses("[with dative] on, upon", "open"),
			[link("on", ["на"]), link("open", ["открытый"])],
			4,
		);
		expect(out.map((s) => s.ru)).toEqual([["на"], ["открытый"]]);
	});

	it("русское слово только у дальнего значения — оно не теряется", () => {
		const out = sensesWithRu(
			senses("one", "two", "three", "four", "pond"),
			[link("pond", ["пруд"])],
			4,
		);
		expect(out.map((s) => s.gloss)).toEqual(["pond", "one", "two", "three"]);
	});

	it("оценка: первым в значении > в перечислении > внутри > общие слова > ничего", () => {
		const score = (gloss: string, en: string, sense = "") =>
			senseScore({ gloss }, { en, sense });
		expect(score("to take, catch", "take")).toBe(5);
		expect(score("to take, catch", "catch")).toBe(4);
		expect(score("a small bird of prey", "bird")).toBe(3);
		expect(score("nails of a hand", "nail")).toBe(2);
		expect(
			score("to have sexual intercourse", "screw", "sexual intercourse"),
		).toBe(1);
		expect(score("bird", "tail")).toBe(0);
	});

	it("леммы формы: частая — первой, редкая рядом с ней — прочь; близкие остаются", () => {
		const counts: Record<string, number> = { be: 8, vodka: 1, sit: 3, feel: 6 };
		const n = (l: string) => counts[l] ?? 0;
		expect(byFrequency(["vodka", "be"], n)).toEqual(["be"]);
		expect(byFrequency(["sit", "feel"], n)).toEqual(["feel", "sit"]);
		expect(byFrequency(["x", "vodka"], n)).toEqual(["vodka", "x"]);
		// casas: у глагола casar значений чуть больше, но слово — «дома».
		expect(byFrequency(["feel", "be"], n)).toEqual(["feel", "be"]);
		expect(byFrequency([], n)).toEqual([]);
	});
});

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

	it("статья: написание, род, IPA, части речи; русские слова — у своего значения, по частоте", () => {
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
				{ pos: "noun", gloss: "home (in various phrases)", ru: ["дом"] },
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
