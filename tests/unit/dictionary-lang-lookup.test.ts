import { describe, expect, it } from "vitest";
import {
	bundleReader,
	type DictBundle,
	lookup,
	prefixes,
	spelling,
	splits,
	withoutJosa,
} from "../../src/core/dictionary";
import { ARTICLE, functionWord } from "../../src/core/function-words";

const sense = (gloss: string, ru: string[] = []) => ({ pos: "x", gloss, ru });
const entry = (gloss: string, ru: string[] = []) => ({
	pos: ["x"],
	senses: [sense(gloss, ru)],
});

const fr: DictBundle = {
	lemmas: {
		homme: entry("man", ["человек", "мужчина"]),
		"l'": entry("the"),
		"aujourd'hui": entry("today", ["сегодня"]),
		"qu'on": entry("que + on"),
		"qu'": entry("that", ["что"]),
		on: entry("one", ["мы"]),
		être: entry("to be", ["быть"]),
		ce: entry("this", ["это"]),
		dire: entry("to say", ["говорить"]),
		nous: entry("we", ["мы", "нас"]),
		aller: entry("to go", ["идти"]),
		il: entry("he", ["он"]),
	},
	forms: { est: ["être"], dites: ["dire"], va: ["aller"] },
};
const it_: DictBundle = {
	lemmas: {
		fare: entry("to do", ["делать"]),
		farlo: entry("compound of fare with lo"),
		lo: entry("it", ["его"]),
		prendere: entry("to take", ["брать"]),
		mi: entry("me", ["меня"]),
		anno: entry("year", ["год"]),
		bene: entry("well", ["хорошо"]),
		glossario: entry("glossary"),
	},
	forms: {},
};
const es: DictBundle = {
	lemmas: {
		di: entry("say", ["скажи"]),
		me: entry("me", ["мне"]),
		lo: entry("it", ["его"]),
		hacer: entry("to do", ["делать"]),
	},
	forms: {},
};
const ru: DictBundle = {
	lemmas: { дом: entry("house") },
	forms: { дома: ["дом"] },
};
const de: DictBundle = {
	lemmas: { haus: entry("house", ["дом"]), "u-bahn": entry("subway") },
	forms: { häuser: ["haus"] },
};

const lemmas = async (
	bundle: DictBundle,
	token: string,
	lang: "fr" | "it" | "es" | "ru" | "de",
) => (await lookup(bundleReader(bundle), token, lang)).map((e) => e.lemma);

describe("поиск в словаре языка (Я5b)", () => {
	it("слово и его форма, регистр и знаки — по ключу языка", async () => {
		expect(await lemmas(de, "Häuser", "de")).toEqual(["haus"]);
		expect(await lemmas(ru, "До́ма", "ru")).toEqual(["дом"]);
		expect(await lemmas(de, "qwzx", "de")).toEqual([]);
	});

	it("элизия: слово с апострофом целиком, если оно со своим русским", async () => {
		expect(await lemmas(fr, "aujourd’hui", "fr")).toEqual(["aujourd'hui"]);
	});

	it("элизия: главное слово первым, затем отрезанное", async () => {
		expect(await lemmas(fr, "L'homme", "fr")).toEqual(["homme", "l'"]);
		expect(await lemmas(it_, "dell'anno", "it")).toEqual(["anno"]);
	});

	it("элизия: статья без русского (`qu'on` — «que + on») уступает разбору", async () => {
		expect(await lemmas(fr, "qu'on", "fr")).toEqual(["on", "qu'"]);
	});

	it("дефис — по частям, вставка `-t-` не слово", async () => {
		expect(await lemmas(fr, "est-ce", "fr")).toEqual(["être", "ce"]);
		expect(await lemmas(fr, "dites-nous", "fr")).toEqual(["dire", "nous"]);
		expect(await lemmas(fr, "va-t-il", "fr")).toEqual(["aller", "il"]);
	});

	it("дефис: ничего с русским — слово целиком, если оно есть", async () => {
		expect(await lemmas(de, "U-Bahn", "de")).toEqual(["u-bahn"]);
	});

	it("глагол с местоимением: итальянский инфинитив без -e, испанский — с ударением", async () => {
		expect(await lemmas(it_, "farlo", "it")).toEqual(["fare", "lo"]);
		expect(await lemmas(it_, "prendermi", "it")).toEqual(["prendere", "mi"]);
		// Два местоимения (`me` + `lo`) — одним хвостом `melo`: находится глагол.
		expect(await lemmas(es, "dímelo", "es")).toEqual(["di"]);
		expect(await lemmas(es, "hacerlo", "es")).toEqual(["hacer", "lo"]);
	});

	it("слово с русским не разбирается: `bene` — не ben + e", async () => {
		expect(await lemmas(it_, "bene", "it")).toEqual(["bene"]);
	});

	it("ничего с русским и разбор не нашёлся — слово как есть", async () => {
		expect(await lemmas(it_, "glossario", "it")).toEqual(["glossario"]);
	});

	it("английский — прежний путь: стяжения не по другим языкам", async () => {
		expect(splits("don't", "en")).toEqual([]);
		expect(splits("l'homme", "de")).toEqual([]);
		expect(splits("farlo", "fr")).toEqual([]);
	});
});

describe("служебные слова по языкам (Я5b)", () => {
	it("артикли — пометкой", () => {
		for (const [lang, word] of [
			["de", "der"],
			["de", "einem"],
			["es", "los"],
			["fr", "les"],
			["fr", "l'"],
			["it", "gli"],
			["pt", "os"],
			["nl", "het"],
			["sv", "ett"],
			["el", "το"],
			["hu", "az"],
		] as const)
			expect(functionWord(word, lang), `${lang} ${word}`).toEqual([ARTICLE]);
	});

	it("слово с другой частой ролью — не артикль", () => {
		expect(functionWord("a", "pt")).toBeUndefined();
		expect(functionWord("o", "ro")).toBeUndefined();
	});

	it("свои переводы вместо мусора словаря", () => {
		expect(functionWord("est", "fr")).toEqual(["есть", "является"]);
		expect(functionWord("parce", "fr")).toEqual(["потому что"]);
		expect(functionWord("zu", "de")).toEqual(["к", "слишком"]);
		expect(functionWord("della", "it")).toEqual(["из", "о"]);
		expect(functionWord("del", "es")).toEqual(["из", "от"]);
	});

	it("английский — прежний список; у языка без списка служебных нет", () => {
		expect(functionWord("the")).toEqual([ARTICLE]);
		expect(functionWord("is")).toEqual(["быть", "являться"]);
		expect(functionWord("the", "de")).toBeUndefined();
		expect(functionWord("der", "en")).toBeUndefined();
		expect(functionWord("и", "ru")).toBeUndefined();
	});
});

const ja: DictBundle = {
	lemmas: {
		いい: entry("good", ["хороший"]),
		勉強: { ...entry("study", ["учёба"]), read: "べんきょう" },
		飲む: { ...entry("to drink", ["пить"]), read: "のむ" },
		喫茶: entry("tea drinking"),
		喫茶店: entry("café", ["кафе"]),
		日本: entry("Japan", ["Япония"]),
		する: entry("to do", ["делать"]),
	},
	forms: { 飲みました: ["飲む"], のむ: ["飲む"], して: ["する"] },
};
const zh: DictBundle = {
	lemmas: {
		學習: { ...entry("to study", ["учиться"]), read: "xuéxí", simp: "学习" },
		學校: { ...entry("school", ["школа"]), read: "xuéxiào", simp: "学校" },
		今天: { ...entry("today", ["сегодня"]), read: "jīntiān" },
	},
	forms: { 学习: ["學習"], 学校: ["學校"] },
};
const cjk = async (bundle: DictBundle, token: string, lang: "ja" | "zh") =>
	(await lookup(bundleReader(bundle), token, lang)).map((e) => e.lemma);

describe("поиск в словаре письма без пробелов (Я9b)", () => {
	it("японское слово целиком и его форма", async () => {
		expect(await cjk(ja, "飲みました", "ja")).toEqual(["飲む"]);
		expect(await cjk(ja, "のむ", "ja")).toEqual(["飲む"]);
		expect(await cjk(ja, "勉強", "ja")).toEqual(["勉強"]);
	});

	it("склеенный хвост (Я9a) — самое длинное начало из словаря", async () => {
		expect(await cjk(ja, "いいです", "ja")).toEqual(["いい"]);
		expect(await cjk(ja, "勉強したい", "ja")).toEqual(["勉強"]);
		expect(await cjk(ja, "していました", "ja")).toEqual(["する"]);
	});

	it("слово целиком есть — начало не ищется, даже без русских слов у целого", async () => {
		expect(await cjk(ja, "喫茶店", "ja")).toEqual(["喫茶店"]);
		expect(await cjk(ja, "喫茶", "ja")).toEqual(["喫茶"]);
	});

	it("одна кана — не начало: `し` от `します` не ищется", async () => {
		expect(prefixes("します")).toEqual(["しま"]);
		expect(await cjk(ja, "します", "ja")).toEqual([]);
		expect(prefixes("日本人")).toEqual(["日本", "日"]);
		expect(await cjk(ja, "日本人", "ja")).toEqual(["日本"]);
	});

	it("у письма с пробелами начала не ищутся", () => {
		expect(prefixes("hauses")).toEqual([]);
		expect(prefixes("дома")).toEqual([]);
	});

	it("китайский: упрощённая запись → традиционная статья; неизвестное сочетание — по началу", async () => {
		expect(await cjk(zh, "学习", "zh")).toEqual(["學習"]);
		expect(await cjk(zh, "學習", "zh")).toEqual(["學習"]);
		expect(await cjk(zh, "学校里", "zh")).toEqual(["學校"]);
	});

	it("китайское написание — письмом слова из реплики", async () => {
		const [entry] = await lookup(bundleReader(zh), "学习", "zh");
		if (!entry) throw new Error("нет статьи");
		expect(spelling(entry, "zh", "学习")).toBe("学习");
		expect(spelling(entry, "zh", "學習")).toBe("學習");
		expect(spelling(entry, "zh")).toBe("學習");
	});
});

describe("служебные слова ja, zh, th (Я9b)", () => {
	it("частицы и связки — свои переводы", () => {
		expect(functionWord("を", "ja")).toEqual(["(прямое дополнение)"]);
		expect(functionWord("です", "ja")).toEqual(["(вежливая связка)"]);
		expect(functionWord("吗", "zh")).toEqual(["(вопрос)"]);
		expect(functionWord("嗎", "zh")).toEqual(["(вопрос)"]);
		expect(functionWord("的", "zh")).toEqual(["(принадлежность)"]);
		expect(functionWord("ครับ", "th")).toEqual(["(вежливо, мужчина)"]);
	});

	it("знаменательные слова — не служебные", () => {
		expect(functionWord("勉強", "ja")).toBeUndefined();
		expect(functionWord("飲みました", "ja")).toBeUndefined();
		expect(functionWord("学习", "zh")).toBeUndefined();
		expect(functionWord("ดื่ม", "th")).toBeUndefined();
	});
});

describe("корейские частицы (этап 32)", () => {
	const of = (pos: string, gloss: string, ru: string[] = []) => ({
		pos: [pos],
		senses: [{ pos, gloss, ru }],
	});
	const ko = bundleReader({
		lemmas: {
			커피: of("noun", "coffee", ["кофе"]),
			집: of("noun", "house", ["дом"]),
			때: of("noun", "time", ["время"]),
			아이: of("noun", "child", ["ребёнок"]),
			아직: of("adv", "still", ["ещё"]),
			아직도: of("adv", "still, yet"),
			가: of("noun", "edge", ["край"]),
			먹: of("verb", "stem"),
		},
		forms: {},
	});
	const lemmas = async (word: string) =>
		(await lookup(ko, word, "ko")).map((e) => e.lemma);

	it("слово находится без частицы, и без двух подряд; самой частицы в ответе нет", async () => {
		expect(await lemmas("커피를")).toEqual(["커피"]);
		expect(await lemmas("집에서는")).toEqual(["집"]);
		expect(await lemmas("때까지")).toEqual(["때"]);
	});

	it("слово целиком важнее, а без русских слов уступает основе с русскими", async () => {
		expect(await lemmas("아이")).toEqual(["아이"]);
		expect(await lemmas("아이가")).toEqual(["아이"]);
		expect(await lemmas("아직도")).toEqual(["아직"]);
	});

	it("частица не отрезается от основы глагола и у других языков", async () => {
		expect(await lemmas("먹은")).toEqual([]);
		expect(await lookup(ko, "커피를", "ja")).toEqual([]);
		expect(withoutJosa("house")).toEqual([]);
		expect(withoutJosa("가")).toEqual([]);
	});

	it("местоимения и частые слова ko и ka — свои переводы", () => {
		expect(functionWord("못", "ko")).toEqual(["не (могу)"]);
		expect(functionWord("제가", "ko")).toEqual(["я (вежливо)"]);
		// «나가» — «выйди», «나이» — «возраст», а не «я» с частицей.
		expect(functionWord("나가", "ko")).toBeUndefined();
		expect(functionWord("나이", "ko")).toBeUndefined();
		expect(functionWord("იყო", "ka")?.[0]).toBe("был");
	});
});
