import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WordRow } from "../../src/core/collection";
import { learningOf, meaningsOf } from "../../src/core/i18n";
import { knownTerms } from "../../src/core/known";
import { presentTerms } from "../../src/core/known-sync";
import {
	answersReady,
	chromeCode,
	chromeNever,
	isLangCode,
	isRtl,
	LANG_CODES,
	langName,
	langOfTrackKey,
	MEANINGS_READY,
	sortedCodes,
} from "../../src/core/languages";
import { deleteWord } from "../../src/db/library";
import { openDb, type WordsDb } from "../../src/db/schema";

// Я1: языки Words — каталог, настройка изучаемых, язык у слов.

/** `LanguageCatalog.codes` в ../Words (Words/Model/LanguageCatalog.swift). */
const WORDS_CODES = [
	"ar",
	"cs",
	"da",
	"de",
	"el",
	"en",
	"es",
	"fi",
	"fr",
	"he",
	"hi",
	"hr",
	"hu",
	"id",
	"it",
	"ja",
	"ka",
	"kk",
	"ko",
	"nb",
	"nl",
	"pl",
	"pt",
	"ro",
	"ru",
	"sv",
	"th",
	"tr",
	"uk",
	"vi",
	"zh",
];

describe("каталог языков", () => {
	it("31 код, как в Words, в том же порядке", () => {
		expect([...LANG_CODES]).toEqual(WORDS_CODES);
		expect(isLangCode("de")).toBe(true);
		expect(isLangCode("no")).toBe(false);
		expect(isLangCode("en-US")).toBe(false);
	});

	it("названия на языке интерфейса, с заглавной", () => {
		expect(langName("de", "en")).toBe("German");
		expect(langName("de", "ru")).toBe("Немецкий");
		expect(langName("nb", "en")).toBe("Norwegian Bokmål");
		expect(langName("nb", "ru")).toBe("Норвежский букмол");
		for (const code of LANG_CODES)
			for (const ui of ["en", "ru"] as const) {
				const name = langName(code, ui);
				expect(name).not.toBe(code.toUpperCase());
				expect(name[0]).toBe(name[0]?.toLocaleUpperCase(ui));
			}
	});

	it("список — по алфавиту названий", () => {
		for (const ui of ["en", "ru"] as const) {
			const names = sortedCodes(ui).map((code) => langName(code, ui));
			expect(names).toEqual([...names].sort(new Intl.Collator(ui).compare));
			expect(names).toHaveLength(31);
		}
		expect(sortedCodes("ru")[0]).toBe("en");
		expect(sortedCodes("en")[0]).toBe("ar");
	});

	it("справа налево — только арабский и иврит, как у Intl", () => {
		expect(LANG_CODES.filter(isRtl)).toEqual(["ar", "he"]);
		const locale = new Intl.Locale("en") as Intl.Locale & {
			getTextInfo?: () => { direction: string };
		};
		if (!locale.getTextInfo) return;
		for (const code of LANG_CODES) {
			const info = (
				new Intl.Locale(code) as unknown as {
					getTextInfo(): { direction: string };
				}
			).getTextInfo();
			expect(isRtl(code)).toBe(info.direction === "rtl");
		}
	});

	it("язык дорожки по trackKey", () => {
		expect(langOfTrackKey("youtube:abc:en.human")).toBe("en");
		expect(langOfTrackKey("netflix:81946364:de.cc")).toBe("de");
		expect(langOfTrackKey("web:h1:en-us.asr")).toBe("en");
		expect(langOfTrackKey("youtube:abc:xx.cc")).toBeNull();
		expect(langOfTrackKey("youtube:abc")).toBeNull();
		expect(langOfTrackKey(undefined)).toBeNull();
	});
});

describe("настройки языка", () => {
	it("изучаемые: по умолчанию английский, мусор и пусто — тоже", () => {
		expect(learningOf(undefined)).toEqual(["en"]);
		expect(learningOf([])).toEqual(["en"]);
		expect(learningOf("de")).toEqual(["en"]);
		expect(learningOf(["no", 5, null])).toEqual(["en"]);
	});

	it("изучаемые: только коды Words, без повторов, в порядке каталога", () => {
		expect(learningOf(["es", "de", "es", "no", "en"])).toEqual([
			"de",
			"en",
			"es",
		]);
		expect(learningOf(["de"])).toEqual(["de"]);
	});

	// Я4a-2: облачный перевод знает любую пару — значения на любом из 31.
	it("значения: все 31 язык, мусор — русский", () => {
		expect(MEANINGS_READY).toEqual(LANG_CODES);
		expect(meaningsOf("en")).toBe("en");
		expect(meaningsOf("ru")).toBe("ru");
		expect(meaningsOf("de")).toBe("de");
		expect(meaningsOf("xx")).toBe("ru");
		expect(meaningsOf(undefined)).toBe("ru");
	});

	it("ответы ИИ по реплике — пока только на русском и английском (Я4b)", () => {
		expect(answersReady("ru")).toBe(true);
		expect(answersReady("en")).toBe(true);
		expect(answersReady("de")).toBe(false);
		expect(answersReady("ja")).toBe(false);
	});
});

describe("Words: профиль по изучаемому языку", () => {
	const pack = {
		profiles: [
			{ id: "R", learningCode: "en", nativeCode: "ru" },
			{ id: "D", learningCode: "de", nativeCode: "ru" },
		],
		decks: [],
		entries: [
			{ profileID: "R", term: "run" },
			{ profileID: "D", term: "laufen" },
		],
	};

	it("по умолчанию — en→ru, немецкий профиль не берётся", () => {
		expect(knownTerms(pack).words).toEqual(["run"]);
		expect([...presentTerms(pack)]).toEqual(["run"]);
	});

	it("пара задаётся явно", () => {
		expect(knownTerms(pack, { learning: "de" }).words).toEqual(["laufen"]);
		expect([...presentTerms(pack, "ru", "de")]).toEqual(["laufen"]);
		expect(() => knownTerms(pack, { learning: "es" })).toThrow(
			"Spanish → Russian",
		);
	});

	it("тексты ошибки для английского — прежние", () => {
		const none = { ...pack, profiles: [] };
		expect(() => knownTerms(none)).toThrow(
			"The pack has no English → Russian profile",
		);
		expect(() => knownTerms(none, { native: "en" })).toThrow(
			"Words has no English → English profile",
		);
	});
});

describe("отмена в Words — в профиль языка слова", () => {
	let db: WordsDb;
	let n = 0;
	beforeEach(() => {
		db = openDb(`languages-${n++}`);
	});
	afterEach(() => db.delete());

	const word = (over: Partial<WordRow>): WordRow => ({
		id: "w",
		videoKey: "youtube:v",
		cueId: "1",
		startMs: 0,
		endMs: 1000,
		term: "laufen",
		lemmas: ["laufen"],
		meaning: "бежать",
		generalMeanings: [],
		example: "x",
		learning: "en",
		createdAt: 1,
		sentTerm: "laufen",
		sentDeck: "YouTube",
		...over,
	});

	it("немецкое слово — remove с learningCode de", async () => {
		await db.words.add(word({ learning: "de" }));
		await deleteWord(db, "w");
		expect((await db.outbox.toArray())[0]).toMatchObject({
			kind: "remove",
			item: { learningCode: "de", nativeCode: "ru", term: "laufen" },
		});
	});

	it("английское — как раньше, en→ru", async () => {
		await db.words.add(word({ term: "run", sentTerm: "run" }));
		await deleteWord(db, "w");
		expect((await db.outbox.toArray())[0]).toMatchObject({
			item: { learningCode: "en", nativeCode: "ru", term: "run" },
		});
	});
});

describe("языки для Chrome Translator (Я3)", () => {
	it("норвежский уходит кодом no, остальные — как в Words", () => {
		expect(chromeCode("nb")).toBe("no");
		expect(chromeCode("de")).toBe("de");
		expect(chromeCode("he")).toBe("he");
	});

	it("грузинский и казахский в любой стороне пары Chrome не переводит", () => {
		expect(chromeNever({ from: "ka", to: "ru" })).toBe(true);
		expect(chromeNever({ from: "en", to: "kk" })).toBe(true);
		expect(chromeNever({ from: "de", to: "ru" })).toBe(false);
		expect(chromeNever({ from: "nb", to: "en" })).toBe(false);
	});
});
