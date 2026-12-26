import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createLangDictionaries,
	dictLangsOf,
	type LangDictDeps,
} from "../../src/adapters/dictionaries";
import type { DictStates } from "../../src/core/dict-state";
import type { DictBundle } from "../../src/core/dictionary";
import type { LangCode } from "../../src/core/languages";
import {
	ensureLangDictionary,
	langDictionaries,
	langDictionaryVersion,
} from "../../src/db/dictionary";
import { openDb, type WordsDb } from "../../src/db/schema";

// Словари языков в фоне (Я6): загрузка по первому видео, очередь, удаление снятых языков.

const bundle = (word: string): DictBundle => ({
	lemmas: { [word]: { pos: ["noun"], senses: [] } },
	forms: {},
});

function setup(db: WordsDb, learning: LangCode[], stored?: unknown) {
	let learn = learning;
	const published: DictStates[] = [];
	const release = new Map<LangCode, () => void>();
	const gates = new Map<LangCode, Promise<void>>();
	const deps: LangDictDeps = {
		db,
		meta: vi.fn(async (lang) => ({
			version: `${lang}-v1`,
			built: "",
			lemmas: 1,
			forms: 0,
			bytes: 0,
		})),
		bundle: vi.fn(async (lang) => {
			await gates.get(lang);
			return bundle(`${lang}-word`);
		}),
		wanted: async () => learn,
		publish: async (states) => {
			published.push(states);
		},
		stored: async () => stored,
		log: vi.fn(),
	};
	const dicts = createLangDictionaries(deps);
	return {
		dicts,
		deps,
		published,
		last: () => published.at(-1),
		setLearning: (next: LangCode[]) => {
			learn = next;
		},
		/** Загрузка языка ждёт `open(lang)`. */
		hold(lang: LangCode) {
			gates.set(
				lang,
				new Promise((done) => {
					release.set(lang, done);
				}),
			);
		},
		open: (lang: LangCode) => release.get(lang)?.(),
	};
}

describe("чьи словари нужны (этап 32)", () => {
	it("изучаемые и выбранные в панели для видео, без повторов", () => {
		expect(
			dictLangsOf(["en", "de"], {
				"youtube:a": { lang: "ka", at: 1 },
				"youtube:b": { lang: "de", at: 2 },
				"youtube:c": { lang: "ka", at: 3 },
			}),
		).toEqual(["en", "de", "ka"]);
		expect(dictLangsOf(["en"], {})).toEqual(["en"]);
		expect(dictLangsOf(["en"], {}, ["ko", "zz"])).toEqual(["en", "ko"]);
	});
});

describe("словари языков в фоне (Я6)", () => {
	let db: WordsDb;
	let n = 0;
	beforeEach(() => {
		db = openDb(`dicts-${n++}`);
	});
	afterEach(() => db.delete());

	it("первое видео на языке: ответ сразу — loading, потом ready; вторая просьба не грузит заново", async () => {
		const s = setup(db, ["en", "de"]);
		s.hold("de");
		expect(await s.dicts.ensure("de")).toEqual({ state: "loading", done: 0 });
		expect(await s.dicts.ensure("de")).toEqual({ state: "loading", done: 0 });
		s.open("de");
		await s.dicts.job("de");
		expect(s.dicts.state("de")).toEqual({ state: "ready" });
		expect(s.last()).toEqual({ de: { state: "ready" } });
		expect(s.deps.bundle).toHaveBeenCalledTimes(1);
		expect(await langDictionaryVersion(db, "de")).toBe("de-v1");
		expect(s.deps.log).toHaveBeenCalledWith(
			expect.stringMatching(
				/^\[Words EX\] словарь de de-v1 загружен за \d+ мс$/,
			),
		);
		// Тот же словарь уже в базе — готов сразу.
		expect(await s.dicts.ensure("de")).toEqual({ state: "ready" });
		expect(s.deps.bundle).toHaveBeenCalledTimes(1);
	});

	it("прогресс пишется в состояние, «готово» — последним", async () => {
		const s = setup(db, ["de"]);
		vi.mocked(s.deps.bundle).mockImplementation(async () => {
			const lemmas: DictBundle["lemmas"] = {};
			for (let i = 0; i < 12_000; i++)
				lemmas[`w${i}`] = { pos: ["noun"], senses: [] };
			return { lemmas, forms: {} };
		});
		await s.dicts.ensure("de");
		await s.dicts.job("de");
		const de = s.published.map((states) => states.de);
		const done = de.flatMap((st) => (st?.state === "loading" ? [st.done] : []));
		expect(done[0]).toBe(0);
		expect(done.some((d) => d > 0 && d < 1)).toBe(true);
		expect(done).toEqual([...done].sort((a, b) => a - b));
		expect(de.at(-1)).toEqual({ state: "ready" });
	});

	it("языки грузятся по очереди", async () => {
		const s = setup(db, ["de", "fr"]);
		s.hold("de");
		await s.dicts.ensure("de");
		await s.dicts.ensure("fr");
		await vi.waitFor(() => expect(s.deps.bundle).toHaveBeenCalledTimes(1));
		// Французский ждёт, пока догрузится немецкий.
		await new Promise((done) => setTimeout(done, 20));
		expect(s.deps.bundle).toHaveBeenCalledTimes(1);
		s.open("de");
		await s.dicts.job("fr");
		expect(s.deps.bundle).toHaveBeenCalledTimes(2);
		expect(await langDictionaries(db)).toEqual(["de", "fr"]);
	});

	it("не изучаемый язык, английский и язык без словаря — none, без загрузки", async () => {
		const s = setup(db, ["en"]);
		expect(await s.dicts.ensure("de")).toEqual({ state: "none" });
		expect(s.last()).toEqual({ de: { state: "none" } });
		expect(await s.dicts.ensure("en")).toEqual({ state: "none" });
		expect(await s.dicts.ensure("ja")).toEqual({ state: "none" });
		expect(s.deps.meta).not.toHaveBeenCalled();
		// Отметили немецкий — `none` снимается, следующий `ensure` грузит.
		s.setLearning(["en", "de"]);
		await s.dicts.prune();
		expect(s.last()).toEqual({});
		expect(await s.dicts.ensure("de")).toEqual({ state: "loading", done: 0 });
	});

	it("сняли язык — словарь удалён из базы и из состояний", async () => {
		const s = setup(db, ["de", "fr"]);
		await s.dicts.ensure("de");
		await s.dicts.ensure("fr");
		await s.dicts.job("fr");
		s.setLearning(["fr"]);
		await s.dicts.prune();
		expect(await langDictionaries(db)).toEqual(["fr"]);
		expect(await db.langLemmas.count()).toBe(1);
		expect(s.last()).toEqual({ fr: { state: "ready" } });
	});

	it("сняли язык посреди загрузки — догружается и удаляет себя", async () => {
		const s = setup(db, ["de"]);
		s.hold("de");
		await s.dicts.ensure("de");
		s.setLearning(["en"]);
		await s.dicts.prune();
		s.open("de");
		await s.dicts.job("de");
		expect(await langDictionaries(db)).toEqual([]);
		expect(await db.langLemmas.count()).toBe(0);
		expect(s.last()).toEqual({});
	});

	it("файл не читается — error; сверка снимает его, и следующий `ensure` пробует снова", async () => {
		const s = setup(db, ["de"]);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.mocked(s.deps.bundle).mockRejectedValueOnce(new Error("нет файла"));
		await s.dicts.ensure("de");
		await s.dicts.job("de");
		expect(s.dicts.state("de")).toEqual({ state: "error" });
		await s.dicts.prune();
		expect(s.dicts.state("de")).toBeUndefined();
		await s.dicts.ensure("de");
		await s.dicts.job("de");
		expect(s.dicts.state("de")).toEqual({ state: "ready" });
		warn.mockRestore();
	});

	it("старт фона: оборванный loading снят, готовые на месте, словари снятых языков удалены", async () => {
		await ensureLangDictionary(db, "de", "de-v1", async () => bundle("haus"));
		await ensureLangDictionary(db, "es", "es-v1", async () => bundle("casa"));
		const s = setup(db, ["de", "fr"], {
			de: { state: "ready" },
			fr: { state: "loading", done: 0.4 },
			es: { state: "ready" },
			xx: { state: "ready" },
		});
		await s.dicts.start();
		expect(s.last()).toEqual({ de: { state: "ready" } });
		expect(await langDictionaries(db)).toEqual(["de"]);
	});
});

describe("состояния словарей из хранилища", () => {
	it("чужие языки, битые и лишние поля отбрасываются, доля — в 0…1", async () => {
		const { dictStatesOf } = await import("../../src/core/dict-state");
		expect(
			dictStatesOf({
				de: { state: "loading", done: 1.7 },
				fr: { state: "ready", extra: 1 },
				en: { state: "ready" },
				// Не язык Words; ja — с Я9b язык со словарём.
				xx: { state: "ready" },
				ja: { state: "ready" },
				es: { state: "loading" },
				it: "ready",
				pt: { state: "none" },
			}),
		).toEqual({
			de: { state: "loading", done: 1 },
			fr: { state: "ready" },
			ja: { state: "ready" },
			pt: { state: "none" },
		});
		expect(dictStatesOf(undefined)).toEqual({});
	});
});
