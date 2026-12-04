import { describe, expect, it, vi } from "vitest";
import type { WordRow } from "../../src/core/collection";
import type { PeekRow } from "../../src/core/diary";
import {
	type ExportDraft,
	type ExportStore,
	exportEpisode,
	peekTranslation,
	phraseCards,
	pickExport,
	sameLine,
	toPhrase,
	type WordsFile,
} from "../../src/core/export";
import { uiLang } from "../../src/core/i18n";
import type { WordsSink } from "../../src/core/ports";
import type { TranslationRecord } from "../../src/core/translation";

// Здесь проверяются русские надписи; английские — в i18n.test.ts.
uiLang.value = "ru";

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
	learning: "en",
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

describe("pickExport", () => {
	const old = word({ id: "old", exportedAt: 5 });
	const fresh = word({
		id: "new",
		cueId: "2",
		startMs: 5000,
		endMs: 7000,
		term: "line",
	});
	const lone = peek({ cueId: "9", key: "v:9", startMs: 20_000, endMs: 22_000 });

	it("по умолчанию только новые слова, с all — все", () => {
		expect(pickExport([old, fresh], []).words.map((w) => w.id)).toEqual([
			"new",
		]);
		expect(pickExport([old, fresh], [], true).words.map((w) => w.id)).toEqual([
			"old",
			"new",
		]);
	});

	it("экспортированная фраза не уходит повторно, с all уходит", () => {
		const done = { ...lone, exportedAt: 5 };
		expect(pickExport([], [done]).peeks).toEqual([]);
		expect(pickExport([], [done], true).peeks).toEqual([done]);
	});

	it("снятая галочка не уходит и с all", () => {
		const off = { ...lone, selected: false };
		expect(pickExport([], [off], true).peeks).toEqual([]);
	});

	it("реплика с экспортированным словом карточкой не становится", () => {
		expect(pickExport([old], [peek()]).peeks).toEqual([]);
		expect(pickExport([old], [peek()], true).peeks).toEqual([]);
	});
});

describe("toPhrase", () => {
	const record = {
		key: "k",
		trackKey: "v:en.human",
		provider: "gemini",
		model: "m",
		promptVersion: 1,
		batches: [],
		byCue: { "1": { ru: "Скажи ещё раз?", idioms: [] } },
	} as TranslationRecord;

	it("перевод из записей, пустой если его нет", () => {
		expect(toPhrase(peek(), [record])).toEqual({
			text: "Could you say that again?",
			startMs: 1000,
			firstAt: 0,
			translation: "Скажи ещё раз?",
		});
		expect(toPhrase(peek({ cueId: "404" }), [record]).translation).toBe("");
	});

	it("audioKey только если есть", () => {
		expect("audioKey" in toPhrase(peek(), [])).toBe(false);
		expect(toPhrase(peek({ audioKey: "a" }), []).audioKey).toBe("a");
	});
});

describe("exportEpisode", () => {
	const video = {
		platform: "youtube",
		videoId: "v",
		title: "T",
		durationMs: 0,
	};
	const draft: ExportDraft = {
		video: video as ExportDraft["video"],
		words: [word({ id: "a" }), word({ id: "b" })],
		phrases: [],
		peekKeys: ["v:7"],
		clips: {},
	};
	const file: WordsFile = { name: "T.wordspack", bytes: new Uint8Array([1]) };

	function setup(
		over: { save?: () => Promise<void>; draft?: ExportDraft | null } = {},
	) {
		const calls: string[] = [];
		const store: ExportStore = {
			exportDraft: async () => {
				calls.push("draft");
				return over.draft === undefined ? draft : over.draft;
			},
			markExported: vi.fn(async () => {
				calls.push("mark");
			}),
		};
		const sink: WordsSink = {
			write: () => {
				calls.push("write");
				return file;
			},
		};
		const save = vi.fn(
			over.save ??
				(async () => {
					calls.push("save");
				}),
		);
		return { calls, store, sink, save };
	}

	it("порядок: черновик, файл, сохранение, статус; статус — тем, что ушли", async () => {
		const { calls, store, sink, save } = setup();
		expect(await exportEpisode({ store, sink, save }, "youtube:v", false)).toBe(
			file,
		);
		expect(calls).toEqual(["draft", "write", "save", "mark"]);
		expect(store.markExported).toHaveBeenCalledWith(["a", "b"], ["v:7"]);
	});

	it("сохранение не удалось — статуса нет, ошибка наружу", async () => {
		const { store, sink, save } = setup({
			save: async () => {
				throw new Error("Invalid filename");
			},
		});
		await expect(
			exportEpisode({ store, sink, save }, "youtube:v", false),
		).rejects.toThrow("Invalid filename");
		expect(store.markExported).not.toHaveBeenCalled();
	});

	it("видео нет — «Видео не найдено», файла нет", async () => {
		const { store, sink, save } = setup({ draft: null });
		await expect(
			exportEpisode({ store, sink, save }, "youtube:v", false),
		).rejects.toThrow("Видео не найдено");
		expect(save).not.toHaveBeenCalled();
	});
});
