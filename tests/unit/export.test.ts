import { describe, expect, it } from "vitest";
import type { WordRow } from "../../src/core/collection";
import type { PeekRow } from "../../src/core/diary";
import { peekTranslation, phraseCards, sameLine } from "../../src/core/export";
import type { TranslationRecord } from "../../src/core/translation";

const peek = (over: Partial<PeekRow> = {}): PeekRow => ({
	key: "v:1",
	videoKey: "v",
	cueId: "1",
	trackKey: "v:en.human",
	text: "Could you say that again?",
	startMs: 1000,
	endMs: 3000,
	count: 1,
	firstAt: 0,
	lastAt: 0,
	selected: true,
	...over,
});

const word = (over: Partial<WordRow> = {}): WordRow => ({
	id: "w",
	videoKey: "v",
	cueId: "1",
	startMs: 1000,
	endMs: 3000,
	term: "say",
	lemmas: ["say"],
	meaning: "сказать",
	generalMeanings: [],
	example: "Could you say that again?",
	createdAt: 0,
	...over,
});

describe("sameLine", () => {
	it("тот же cueId или перекрытие от половины короткой реплики", () => {
		const a = { cueId: "1", startMs: 1000, endMs: 3000 };
		expect(sameLine(a, { ...a })).toBe(true);
		// Автосубтитры после нарезки: другой id, почти то же время.
		expect(sameLine(a, { cueId: "9", startMs: 1200, endMs: 3100 })).toBe(true);
		// Короткая реплика целиком внутри длинной.
		expect(sameLine(a, { cueId: "9", startMs: 1500, endMs: 2000 })).toBe(true);
	});

	it("реплики людей, зашедшие друг на друга на 100 мс, — разные", () => {
		const a = { cueId: "1", startMs: 1000, endMs: 3000 };
		expect(sameLine(a, { cueId: "2", startMs: 2900, endMs: 5000 })).toBe(false);
		expect(sameLine(a, { cueId: "2", startMs: 3000, endMs: 5000 })).toBe(false);
	});
});

describe("phraseCards (F7)", () => {
	it("слово в той же реплике — фразы нет, реплика без слова — фраза есть", () => {
		const other = peek({ cueId: "2", key: "v:2", startMs: 5000, endMs: 7000 });
		const cards = phraseCards([peek(), other], [word()]);
		expect(cards.map((p) => p.cueId)).toEqual(["2"]);
	});

	it("снятая галочка — фразы нет", () => {
		expect(phraseCards([peek({ selected: false })], [])).toEqual([]);
	});

	it("слово уже экспортировано — реплика всё равно не становится карточкой", () => {
		expect(phraseCards([peek()], [word({ exportedAt: 5 })])).toEqual([]);
	});

	it("автосубтитры: другой cueId с перекрытием — та же реплика", () => {
		const words = [word({ cueId: "asr-9", startMs: 1200, endMs: 3100 })];
		expect(phraseCards([peek()], words)).toEqual([]);
	});

	it("реплики, зашедшие на 100 мс, — разные: фраза остаётся", () => {
		const words = [word({ cueId: "0", startMs: -1000, endMs: 1100 })];
		expect(phraseCards([peek()], words)).toHaveLength(1);
	});

	it("пустой или пробельный текст — фразы нет; порядок по startMs", () => {
		const late = peek({ cueId: "3", startMs: 9000, endMs: 10_000 });
		const early = peek({ cueId: "2", startMs: 4000, endMs: 5000 });
		const cards = phraseCards(
			[late, peek({ text: "  \n " }), early, peek({ text: "" })],
			[],
		);
		expect(cards.map((p) => p.cueId)).toEqual(["2", "3"]);
	});
});

describe("peekTranslation", () => {
	const record = (
		over: Partial<TranslationRecord> & { ru?: string; fallback?: boolean },
	): TranslationRecord => {
		const { ru = "перевод", fallback, ...rest } = over;
		return {
			key: "k",
			trackKey: "t",
			provider: "gemini",
			model: "m",
			promptVersion: 1,
			batches: [],
			byCue: {
				"1": {
					ru,
					idioms: [],
					...(fallback && { fallback: "limit" as const }),
				},
			},
			...rest,
		};
	};

	it("облачный лучше Chrome, и порядок записей не влияет", () => {
		const chrome = record({ key: "a", provider: "chrome", ru: "хром" });
		const cloud = record({ key: "b", provider: "anthropic", ru: "облако" });
		expect(peekTranslation([chrome, cloud], "1")).toBe("облако");
		expect(peekTranslation([cloud, chrome], "1")).toBe("облако");
	});

	it("без запасного перевода лучше; новая версия промпта лучше", () => {
		const fb = record({ key: "a", ru: "запасной", fallback: true });
		const ok = record({ key: "b", ru: "обычный" });
		expect(peekTranslation([fb, ok], "1")).toBe("обычный");
		const old = record({ key: "c", ru: "старый", promptVersion: 1 });
		const fresh = record({ key: "d", ru: "новый", promptVersion: 2 });
		expect(peekTranslation([old, fresh], "1")).toBe("новый");
	});

	it("строка только у Chrome — берём её; нет строки — пустая", () => {
		const chrome = record({ provider: "chrome", ru: "хром" });
		const cloudWithout = record({ key: "z", provider: "anthropic", ru: "  " });
		expect(peekTranslation([cloudWithout, chrome], "1")).toBe("хром");
		expect(peekTranslation([chrome], "404")).toBe("");
		expect(peekTranslation([], "1")).toBe("");
	});
});
