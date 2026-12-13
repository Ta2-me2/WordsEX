import { describe, expect, it, vi } from "vitest";
import {
	baseForm,
	createCollection,
	firstMeaning,
	knownFor,
	type SavedWord,
	savedFor,
	savedOfLang,
	savedTokens,
	termLemmas,
	timeCode,
	type WordRow,
	wordStatus,
} from "../../src/core/collection";
import { type Cue, tokenize } from "../../src/core/cues";
import type { DictEntry } from "../../src/core/dictionary";
import { uiLang } from "../../src/core/i18n";
import type { WordCard } from "../../src/core/word-card";

// Здесь проверяются русские надписи; английские — в i18n.test.ts.
uiLang.value = "ru";

const entry = (lemma: string, ru: string[] = ["слово"], ipa?: string) =>
	({
		lemma,
		pos: ["verb"],
		senses: [{ pos: "verb", gloss: "", ru }],
		...(ipa && { ipa }),
	}) satisfies DictEntry;

// Словарь немецкого в подделке поиска (Я6b): статьи по слову как в реплике.
const ZEILE: DictEntry = {
	lemma: "zeile",
	head: "Zeile",
	g: "f",
	ipa: "/ˈt͡saɪ̯lə/",
	pos: ["noun"],
	senses: [{ pos: "noun", gloss: "line", ru: ["строка", "строчка"] }],
};
const SEHEN = entry("sehen", ["видеть", "смотреть"], "/ˈzeːən/");
// Японский и китайский (Я9b): чтение вместо IPA, китайская запись — письмом реплики.
const NOMU: DictEntry = {
	lemma: "飲む",
	read: "のむ",
	pos: ["verb"],
	senses: [{ pos: "verb", gloss: "to drink", ru: ["пить"] }],
};
const XUEXI: DictEntry = {
	lemma: "學習",
	read: "xuéxí",
	simp: "学习",
	pos: ["verb"],
	senses: [{ pos: "verb", gloss: "to study", ru: ["учиться", "изучать"] }],
};
const GERMAN: Record<string, DictEntry[]> = {
	Zeilen: [ZEILE],
	Zeile: [ZEILE],
	sah: [SEHEN],
	sehen: [SEHEN],
	飲みました: [NOMU],
	学习: [XUEXI],
};

const saved = (term: string, lemmas: string[]): SavedWord => ({
	id: `w-${term}`,
	lemmas,
});

describe("termLemmas", () => {
	it("форма сводится к лемме", () => {
		expect(termLemmas("ran", [entry("run")])).toEqual(["run"]);
	});
	it("у left две леммы", () => {
		expect(termLemmas("left", [entry("left"), entry("leave")])).toEqual([
			"left",
			"leave",
		]);
	});
	it("без статей — само слово в нижнем регистре, апостроф прямой", () => {
		expect(termLemmas("Tyler", [])).toEqual(["tyler"]);
		expect(termLemmas("Y’all", [])).toEqual(["y'all"]);
	});
	it("стяжение — только оно само", () => {
		expect(termLemmas("you're", [entry("you"), entry("be")])).toEqual([
			"you're",
		]);
	});
	it("словосочетание — лемма его статьи", () => {
		expect(termLemmas("gave up", [entry("give up")])).toEqual(["give up"]);
	});
});

describe("savedTokens: подсветка во всех формах", () => {
	const mark = (
		text: string,
		found: Record<string, DictEntry[]>,
		words: SavedWord[],
	) => {
		const tokens = tokenize(text);
		return [...savedTokens(tokens, found, words)].map((i) => tokens[i]?.text);
	};
	const run = {
		ran: [entry("run")],
		runs: [entry("run")],
		run: [entry("run")],
	};

	it("сохранено run — подсвечены ran и runs", () => {
		expect(mark("He ran and runs", run, [saved("run", ["run"])])).toEqual([
			"ran",
			"runs",
		]);
	});
	it("сохранено ran (лемма run) — подсвечено run", () => {
		expect(mark("They run home", run, [saved("ran", ["run"])])).toEqual([
			"run",
		]);
	});
	it("left: сохранена лемма leave — подсвечено leaves", () => {
		expect(
			mark("She leaves now", { leaves: [entry("leave")] }, [
				saved("left", ["left", "leave"]),
			]),
		).toEqual(["leaves"]);
	});
	it("выражение give up: gave up, gives it up, gave it all up", () => {
		const found = {
			gave: [entry("give")],
			gives: [entry("give")],
			up: [entry("up")],
		};
		const word = saved("give up", ["give up"]);
		// Лемма выражения сравнивается по словам: give → gave, up → up.
		expect(mark("She gave up", found, [word])).toEqual(["gave", "up"]);
		expect(mark("He gives it up", found, [word])).toEqual([
			"gives",
			"it",
			"up",
		]);
		expect(mark("He gave it all up", found, [word])).toEqual([
			"gave",
			"it",
			"all",
			"up",
		]);
	});
	it("выражение без статьи лежит как в реплике и находит себя", () => {
		const found = { pulled: [entry("pull")] };
		const word = saved("pulled it off", ["pulled it off"]);
		expect(mark("He pulled it off", found, [word])).toEqual([
			"pulled",
			"it",
			"off",
		]);
	});
	it("разрыв из трёх слов выражение не собирает", () => {
		const found = { gave: [entry("give")], up: [entry("up")] };
		expect(
			mark("He gave it to them up", found, [saved("give up", ["give up"])]),
		).toEqual([]);
	});
	it("up или give по отдельности выражение не подсвечивают", () => {
		const found = { gave: [entry("give")], up: [entry("up")] };
		const word = saved("give up", ["give up"]);
		expect(mark("Look up there", found, [word])).toEqual([]);
		expect(mark("She gave money", found, [word])).toEqual([]);
	});
	it("сохранённое you're не подсвечивает you", () => {
		const found = {
			you: [entry("you")],
			"you're": [entry("you"), entry("be")],
		};
		expect(
			mark("You said you're fine", found, [saved("you're", ["you're"])]),
		).toEqual(["you're"]);
	});
	it("пустая коллекция — ничего", () => {
		expect(mark("He ran", run, [])).toEqual([]);
	});
});

describe("knownFor", () => {
	it("есть среди известных — да, по любой из лемм", () => {
		const known = [{ lemmas: ["go"] }, { lemmas: ["run"] }];
		expect(knownFor(["left", "run"], known)).toBe(true);
	});
	it("нет слова или пустые леммы — нет", () => {
		expect(knownFor(["run"], [{ lemmas: ["go"] }])).toBe(false);
		expect(knownFor([], [{ lemmas: ["go"] }])).toBe(false);
		expect(knownFor(["run"], [])).toBe(false);
	});
});

describe("savedFor", () => {
	it("нет слова — пусто", () => {
		expect(savedFor(["run"], [saved("go", ["go"])])).toEqual([]);
	});
	it("все записи слова по любой из лемм", () => {
		const list = [
			saved("a", ["run"]),
			saved("b", ["go"]),
			saved("c", ["left", "run"]),
		];
		expect(savedFor(["run"], list)).toEqual(["w-a", "w-c"]);
	});
});

describe("savedOfLang (Я8a)", () => {
	it("слова языка дорожки; без языка — английские", () => {
		const list = [
			{ id: "en", lemmas: ["die"] },
			{ id: "de", lemmas: ["die"], learning: "de" as const },
			{ id: "es", lemmas: ["la"], learning: "es" as const },
		];
		expect(savedOfLang(list, "en").map((w) => w.id)).toEqual(["en"]);
		expect(savedOfLang(list, "de").map((w) => w.id)).toEqual(["de"]);
		expect(savedOfLang(list, "fr")).toEqual([]);
	});
});

describe("firstMeaning", () => {
	it("слова через запятую", () => {
		expect(
			firstMeaning(
				{ kind: "words", word: "ran", words: ["бегать", "бег"] },
				null,
			),
		).toBe("бегать, бег");
	});
	it("значение идиомы важнее", () => {
		expect(
			firstMeaning(
				{ kind: "words", word: "it", words: ["это"] },
				null,
				"справиться",
			),
		).toBe("справиться");
	});
	it("нет статьи — строка переводчика или пусто", () => {
		const card = { kind: "unknown", word: "Tyler" } as const;
		expect(firstMeaning(card, "Тайлер")).toBe("Тайлер");
		expect(firstMeaning(card, null)).toBe("");
		expect(firstMeaning(card, undefined)).toBe("");
	});
	it("Н7: строки переводчика нет — английское значение статьи, как в попапе", () => {
		const card: WordCard = {
			kind: "unknown",
			word: "駐輪場",
			gloss: ["bicycle parking area"],
		};
		expect(firstMeaning(card, null)).toBe("bicycle parking area");
		expect(firstMeaning(card, "велопарковка")).toBe("велопарковка");
	});
	it("артикль — пусто", () => {
		expect(
			firstMeaning({ kind: "note", word: "a", note: "артикль" }, null),
		).toBe("");
	});
});

describe("timeCode и статус", () => {
	it("минуты и часы", () => {
		expect(timeCode(5000)).toBe("0:05");
		expect(timeCode(754_000)).toBe("12:34");
		expect(timeCode(3_723_000)).toBe("1:02:03");
	});
	it("сохранено → экспортировано", () => {
		expect(wordStatus({})).toBe("сохранено");
		expect(wordStatus({ exportedAt: 1 })).toBe("экспортировано");
		expect(wordStatus({ exportedAt: 1, sentDeck: "x" })).toBe("в Words");
		expect(wordStatus({ exportedAt: 1, sentDeck: "A › B" })).toBe("в Words");
	});
});

describe("baseForm", () => {
	it("лемма первой статьи, слово без статьи и стяжение — как есть", () => {
		expect(baseForm("doing", [entry("do")])).toBe("do");
		expect(baseForm("gave up", [entry("give up")])).toBe("give up");
		expect(baseForm("Tyler", [])).toBe("Tyler");
		// Немецкое существительное без `head` — с заглавной; английское — ключ леммы.
		const licht = { ...entry("licht"), pos: ["noun", "adj"] };
		expect(baseForm("Licht", [licht], "de")).toBe("Licht");
		expect(baseForm("Licht", [licht])).toBe("licht");
		expect(baseForm("you're", [entry("you"), entry("be")])).toBe("you're");
	});
});

describe("createCollection", () => {
	const cue: Cue = {
		id: "7",
		startMs: 1000,
		endMs: 3000,
		text: "Tyler ran away.",
	};
	function setup(failAdd = false) {
		const rows: WordRow[] = [];
		const store = {
			savedWords: vi.fn(
				async (): Promise<SavedWord[]> =>
					rows.map((r) => ({ id: r.id, lemmas: r.lemmas })),
			),
			addWord: vi.fn(async (row: WordRow) => {
				if (failAdd) throw new Error("диск");
				rows.push(row);
			}),
			refineWord: vi.fn(async () => {}),
			wordReady: vi.fn(async () => {}),
			deleteWord: vi.fn(async (id: string) => {
				rows.splice(
					rows.findIndex((r) => r.id === id),
					1,
				);
			}),
		};
		const lookup = {
			lookupWords: vi.fn(async (words: string[], lang?: string) =>
				Object.fromEntries(
					words.map((w) => [
						w,
						lang && lang !== "en"
							? (GERMAN[w] ?? [])
							: w === "ran"
								? [entry("run", ["бегать"], "/ræn/")]
								: w === "see"
									? [entry("see", ["видеть"], "/siː/")]
									: [],
					]),
				),
			),
		};
		return {
			rows,
			store,
			collection: createCollection({ store, lookup, now: () => 42 }),
		};
	}

	it("remove убирает слово из saved", async () => {
		const { collection } = setup();
		const id = await collection.add({
			videoKey: "netflix:1",
			learning: "en",
			cue,
			term: "ran",
			meaning: "бежал",
		});
		await collection.remove([id]);
		expect(collection.saved.value).toEqual([]);
	});

	it("refine: начальная форма от LLM, статья этой формы; значение прежнее — условие записи", async () => {
		const { store, collection } = setup();
		await collection.refine(
			"id",
			{ term: "saw", meaning: "пила" },
			{ lemma: "see", meaning: "видеть" },
		);
		expect(store.refineWord).toHaveBeenCalledWith("id", "пила", {
			term: "see",
			lemma: "see",
			meaning: "видеть",
			generalMeanings: ["видеть"],
			ipa: "/siː/",
		});
	});

	it("add: слово не с английской дорожки — леммы и форма как есть, без английского словаря (Я4b)", async () => {
		const { rows, collection } = setup();
		await collection.add({
			videoKey: "youtube:de",
			learning: "de",
			cue,
			term: "Was",
			meaning: "строка",
		});
		// Ни статьи, ни служебного «was» → «быть»: немецкое «Was» — не английское.
		expect(rows[0]).toMatchObject({
			term: "Was",
			lemmas: ["was"],
			generalMeanings: [],
			learning: "de",
		});
		expect(rows[0]).not.toHaveProperty("ipa");
	});

	it("add немецкого — по немецкому словарю: начальная форма как в словаре, род в лемме не нужен, IPA (Я6b)", async () => {
		const { rows, collection } = setup();
		await collection.add({
			videoKey: "youtube:de",
			learning: "de",
			cue,
			term: "Zeilen",
			meaning: "строка, строчка",
		});
		expect(rows[0]).toMatchObject({
			term: "Zeile",
			lemmas: ["zeile"],
			meaning: "строка, строчка",
			generalMeanings: ["строка", "строчка"],
			ipa: "/ˈt͡saɪ̯lə/",
			learning: "de",
		});
	});

	it("add японского и китайского: начальная форма, чтение в транскрипции, `learning` (Я9b)", async () => {
		const { rows, collection } = setup();
		await collection.add({
			videoKey: "youtube:ja",
			learning: "ja",
			cue,
			term: "飲みました",
			meaning: "пить",
		});
		await collection.add({
			videoKey: "youtube:zh",
			learning: "zh",
			cue,
			term: "学习",
			meaning: "учиться",
		});
		expect(rows[0]).toMatchObject({
			term: "飲む",
			lemmas: ["飲む"],
			ipa: "のむ",
			generalMeanings: ["пить"],
			learning: "ja",
		});
		expect(rows[1]).toMatchObject({
			term: "学习",
			lemmas: ["學習"],
			ipa: "xuéxí",
			learning: "zh",
		});
	});

	it("refine: слово не с английской дорожки — без английского словаря, его омограф не мешает (Я4b)", async () => {
		const { store, collection } = setup();
		// В английском словаре «see» есть: немецкому слову его значения и IPA не нужны.
		await collection.refine(
			"id",
			{ term: "sah", meaning: "видел" },
			{ lemma: "see", meaning: "видеть" },
			"de",
		);
		expect(store.refineWord).toHaveBeenCalledWith("id", "видел", {
			term: "see",
			lemma: "see",
			meaning: "видеть",
		});
	});

	it("refine немецкого — по немецкому словарю: общие значения и IPA формы от ИИ (Я6b)", async () => {
		const { store, collection } = setup();
		await collection.refine(
			"id",
			{ term: "sah", meaning: "видел" },
			{ lemma: "sehen", meaning: "видеть" },
			"de",
		);
		expect(store.refineWord).toHaveBeenCalledWith("id", "видел", {
			term: "sehen",
			lemma: "sehen",
			meaning: "видеть",
			generalMeanings: ["видеть", "смотреть"],
			ipa: "/ˈzeːən/",
		});
	});

	it("refine: стяжение остаётся собой, даже если LLM назвала be", async () => {
		const { store, collection } = setup();
		await collection.refine(
			"id",
			{ term: "you're", meaning: "ты" },
			{ lemma: "be", meaning: "ты есть" },
		);
		expect(store.refineWord).toHaveBeenCalledWith(
			"id",
			"ты",
			expect.objectContaining({
				term: "you're",
				lemma: "you're",
				meaning: "ты есть",
			}),
		);
	});

	it("add собирает строку и обновляет saved", async () => {
		const { rows, collection } = setup();
		await collection.add({
			videoKey: "netflix:1",
			learning: "en",
			cue,
			term: "ran",
			meaning: "бежал",
			exampleTranslation: "Тайлер убежал.",
		});
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			videoKey: "netflix:1",
			cueId: "7",
			startMs: 1000,
			endMs: 3000,
			term: "run",
			lemmas: ["run"],
			meaning: "бежал",
			generalMeanings: ["бегать"],
			ipa: "/ræn/",
			example: "Tyler ran away.",
			exampleTranslation: "Тайлер убежал.",
			createdAt: 42,
		});
		expect(rows[0]?.id).toBeTruthy();
		expect(collection.saved.value.map((w) => w.lemmas)).toEqual([["run"]]);
	});

	it("слово без статьи: лемма — оно само, общих значений нет", async () => {
		const { rows, collection } = setup();
		await collection.add({
			videoKey: "v",
			learning: "en",
			cue,
			term: "Tyler",
			meaning: "Тайлер",
		});
		expect(rows[0]).toMatchObject({ lemmas: ["tyler"], generalMeanings: [] });
		expect(rows[0]).not.toHaveProperty("ipa");
		expect(rows[0]).not.toHaveProperty("exampleTranslation");
	});

	it("язык слова — с дорожки (Я1); значения по-русски — поля `lang` нет", async () => {
		const { rows, collection } = setup();
		await collection.add({
			videoKey: "youtube:de",
			learning: "de",
			cue,
			term: "ran",
			meaning: "м",
		});
		expect(rows[0]).toMatchObject({ learning: "de" });
		expect(rows[0]).not.toHaveProperty("lang");
	});

	it("ошибка записи — исключение, saved не меняется", async () => {
		const { collection } = setup(true);
		await expect(
			collection.add({
				videoKey: "v",
				learning: "en",
				cue,
				term: "ran",
				meaning: "м",
			}),
		).rejects.toThrow("диск");
		expect(collection.saved.value).toEqual([]);
	});

	it("ошибка чтения при refresh не падает", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const collection = createCollection({
			store: {
				savedWords: async () => {
					throw new Error("нет");
				},
				addWord: async () => {},
				refineWord: async () => {},
				deleteWord: async () => {},
				wordReady: async () => {},
			},
			lookup: { lookupWords: async () => ({}) },
		});
		await expect(collection.refresh()).resolves.toBeUndefined();
		expect(collection.saved.value).toEqual([]);
		warn.mockRestore();
	});
});
