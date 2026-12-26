import { signal } from "@preact/signals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chromeInfo } from "../../src/adapters/translators/chrome";
import type { Cue } from "../../src/core/cues";
import {
	type LangCode,
	type LangPair,
	pairKey,
} from "../../src/core/languages";
import type {
	PackAvailability,
	TranslationStore,
	Translator,
	TranslatorPack,
} from "../../src/core/ports";
import { providerError } from "../../src/core/retry";
import {
	createTranslation,
	RUSH_MS,
	type TranslatorChoice,
	translateTrack,
} from "../../src/core/translate-runner";
import {
	type BatchContext,
	type BatchOutcome,
	type CueTranslation,
	headOf,
	type Prep,
	pairInfo,
	type TranslationRecord,
	type TranslatorInfo,
} from "../../src/core/translation";

const INFO = {
	provider: "fake",
	model: "m",
	promptVersion: 1,
	kind: "local",
} as const;
const TRACK = "youtube:abc:en.human";
const KEY = `${TRACK}:fake:m:1`;

const cuesOf = (n: number): Cue[] =>
	Array.from({ length: n }, (_, i) => ({
		id: String(i),
		startMs: i * 1000,
		endMs: i * 1000 + 900,
		text: `line ${i}`,
	}));

function fakeTranslator(fail?: (batch: readonly Cue[]) => boolean) {
	const calls: string[][] = [];
	const translator: Translator = {
		info: INFO,
		translateBatch: async (cues) => {
			calls.push(cues.map((c) => c.id));
			if (fail?.(cues)) throw new Error("отказ");
			return { items: cues.map((c) => ({ id: c.id, ru: `ru ${c.text}` })) };
		},
	};
	return { translator, calls };
}

// Хранилище в памяти: слияние пачек, как в db/library.
function memoryStore() {
	const rows = new Map<string, TranslationRecord>();
	const store: TranslationStore = {
		getTranslation: async (key) => structuredClone(rows.get(key) ?? null),
		putTranslated: async (head, byCue, batch) => {
			const old = rows.get(head.key);
			rows.set(head.key, {
				...old,
				...head,
				byCue: { ...old?.byCue, ...byCue },
				batches: [...(old?.batches ?? []), batch],
			});
		},
		putPrepared: async (head, prep) => {
			const old = rows.get(head.key);
			rows.set(head.key, { byCue: {}, batches: [], ...old, ...head, ...prep });
		},
	};
	return { store, rows };
}

beforeEach(() => {
	vi.spyOn(console, "info").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function run(
	translator: Translator,
	store: TranslationStore,
	cues: Cue[],
	signal = new AbortController().signal,
	position?: () => number,
) {
	const seen: Record<string, CueTranslation> = {};
	const done = translateTrack({
		translator,
		store,
		trackKey: TRACK,
		cues,
		signal,
		onCues: (byCue) => Object.assign(seen, byCue),
		...(position && { position }),
	});
	return { done, seen };
}

describe("translateTrack", () => {
	it("вся дорожка пачками по 50, каждая фраза — в onCues и в кэш", async () => {
		const { translator, calls } = fakeTranslator();
		const { store, rows } = memoryStore();
		const { done, seen } = run(translator, store, cuesOf(120));
		expect(await done).toEqual({
			cached: 0,
			translated: 120,
			fallback: 0,
			failed: 0,
		});
		expect(calls.map((c) => c.length)).toEqual([50, 50, 20]);
		expect(Object.keys(seen)).toHaveLength(120);
		expect(seen["7"]).toEqual({ ru: "ru line 7", idioms: [] });
		const row = rows.get(KEY);
		expect(Object.keys(row?.byCue ?? {})).toHaveLength(120);
		expect(row?.batches).toEqual([
			{ range: ["0", "49"], status: "done" },
			{ range: ["50", "99"], status: "done" },
			{ range: ["100", "119"], status: "done" },
		]);
	});

	it("повторное открытие — 0 вызовов переводчика, всё из кэша", async () => {
		const { store } = memoryStore();
		await run(fakeTranslator().translator, store, cuesOf(60)).done;
		const again = fakeTranslator();
		const { done, seen } = run(again.translator, store, cuesOf(60));
		expect(await done).toEqual({
			cached: 60,
			translated: 0,
			fallback: 0,
			failed: 0,
		});
		expect(again.calls).toHaveLength(0);
		expect(Object.keys(seen)).toHaveLength(60);
	});

	it("частичный кэш — переводятся только недостающие", async () => {
		const { store } = memoryStore();
		await store.putTranslated(
			{
				key: KEY,
				trackKey: TRACK,
				provider: "fake",
				model: "m",
				promptVersion: 1,
			},
			{ "0": { ru: "старое", idioms: [] }, "2": { ru: "старое", idioms: [] } },
			{ range: ["0", "2"], status: "done" },
		);
		const { translator, calls } = fakeTranslator();
		const { done, seen } = run(translator, store, cuesOf(4));
		expect(await done).toEqual({
			cached: 2,
			translated: 2,
			fallback: 0,
			failed: 0,
		});
		expect(calls).toEqual([["1", "3"]]);
		expect(seen["0"]?.ru).toBe("старое");
	});

	it("отмена посреди дорожки: дальше ничего не пишется и не отдаётся", async () => {
		const abort = new AbortController();
		const { store, rows } = memoryStore();
		const translator: Translator = {
			info: INFO,
			translateBatch: async (cues) => {
				if (cues[0]?.id === "50") abort.abort();
				return { items: cues.map((c) => ({ id: c.id, ru: "ru" })) };
			},
		};
		const { done, seen } = run(translator, store, cuesOf(150), abort.signal);
		expect((await done).translated).toBe(50);
		expect(Object.keys(seen)).toHaveLength(50);
		expect(Object.keys(rows.get(KEY)?.byCue ?? {})).toHaveLength(50);
	});

	it("упавшая пачка не останавливает следующие", async () => {
		const { translator, calls } = fakeTranslator((b) => b[0]?.id === "0");
		const { store, rows } = memoryStore();
		const { done } = run(translator, store, cuesOf(70));
		expect(await done).toEqual({
			cached: 0,
			translated: 20,
			fallback: 0,
			failed: 50,
		});
		expect(calls).toHaveLength(2);
		expect(rows.get(KEY)?.batches).toEqual([
			{ range: ["50", "69"], status: "done" },
		]);
	});

	it("пустой ответ и чужие id не считаются переводом", async () => {
		const translator: Translator = {
			info: INFO,
			translateBatch: async () => ({
				items: [
					{ id: "0", ru: "  " },
					{ id: "1", ru: "да" },
					{ id: "99", ru: "чужое" },
				],
			}),
		};
		const { store, rows } = memoryStore();
		expect(await run(translator, store, cuesOf(2)).done).toEqual({
			cached: 0,
			translated: 1,
			fallback: 0,
			failed: 1,
		});
		expect(Object.keys(rows.get(KEY)?.byCue ?? {})).toEqual(["1"]);
	});

	it("сломанный кэш — переводим всё", async () => {
		const { translator } = fakeTranslator();
		const store: TranslationStore = {
			getTranslation: () => Promise.reject(new Error("БД")),
			putTranslated: () => Promise.reject(new Error("БД")),
			putPrepared: () => Promise.reject(new Error("БД")),
		};
		expect(await run(translator, store, cuesOf(3)).done).toMatchObject({
			translated: 3,
		});
	});
});

const PREP: Prep = {
	glossary: [{ en: "Joey", ru: "Джоуи" }],
	characters: [{ name: "Joey", gender: "m" }],
	synopsis: "Друзья в кафе.",
};

// LLM-переводчик: подготовка и контекст пачки (F4, этап 7).
function llmTranslator(prepare: () => Promise<Prep> = async () => PREP) {
	const prepares: number[] = [];
	const contexts: (BatchContext | undefined)[] = [];
	const translator: Translator = {
		info: INFO,
		prepare: async (cues) => {
			prepares.push(cues.length);
			return prepare();
		},
		translateBatch: async (cues, _signal, context) => {
			contexts.push(context);
			return {
				items: cues.map((c) => ({
					id: c.id,
					ru: `ru ${c.text}`,
					idioms: [{ tokens: [0], expr: "line", meaning: "строка" }],
				})),
			};
		},
	};
	return { translator, prepares, contexts };
}

describe("translateTrack: подготовка и контекст", () => {
	it("подготовка — один раз по всей дорожке, ложится в кэш и уходит в каждую пачку", async () => {
		const { translator, prepares, contexts } = llmTranslator();
		const { store, rows } = memoryStore();
		await run(translator, store, cuesOf(120)).done;
		expect(prepares).toEqual([120]);
		expect(contexts.map((c) => c?.prep)).toEqual([PREP, PREP, PREP]);
		expect(rows.get(KEY)).toMatchObject(PREP);
	});

	it("идиомы из ответа ложатся в перевод фразы", async () => {
		const { store, rows } = memoryStore();
		const { done, seen } = run(llmTranslator().translator, store, cuesOf(2));
		await done;
		expect(seen["1"]?.idioms).toEqual([
			{ tokens: [0], expr: "line", meaning: "строка" },
		]);
		expect(rows.get(KEY)?.byCue["1"]?.idioms).toHaveLength(1);
	});

	it("контекст — по 5 соседей из полной дорожки, у краёв меньше", async () => {
		const { translator, contexts } = llmTranslator();
		const { store } = memoryStore();
		await run(translator, store, cuesOf(120)).done;
		const ids = (cues: readonly Cue[] | undefined) => cues?.map((c) => c.id);
		expect(ids(contexts[0]?.before)).toEqual([]);
		expect(ids(contexts[0]?.after)).toEqual(["50", "51", "52", "53", "54"]);
		expect(ids(contexts[1]?.before)).toEqual(["45", "46", "47", "48", "49"]);
		expect(ids(contexts[2]?.after)).toEqual([]);
	});

	it("соседи берутся и из уже переведённых фраз", async () => {
		const { store } = memoryStore();
		await store.putTranslated(
			{
				key: KEY,
				trackKey: TRACK,
				provider: "fake",
				model: "m",
				promptVersion: 1,
			},
			Object.fromEntries(
				["0", "1", "2"].map((id) => [id, { ru: "старое", idioms: [] }]),
			),
			{ range: ["0", "2"], status: "done" },
		);
		const { translator, contexts } = llmTranslator();
		await run(translator, store, cuesOf(6)).done;
		expect(contexts[0]?.before.map((c) => c.id)).toEqual(["0", "1", "2"]);
	});

	it("полный кэш с подготовкой — 0 запросов: ни подготовки, ни пачек", async () => {
		const { store } = memoryStore();
		await run(llmTranslator().translator, store, cuesOf(60)).done;
		const again = llmTranslator();
		const { done } = run(again.translator, store, cuesOf(60));
		expect(await done).toMatchObject({ cached: 60, translated: 0 });
		expect(again.prepares).toEqual([]);
		expect(again.contexts).toEqual([]);
	});

	it("недостающие фразы при готовой подготовке — подготовка из кэша", async () => {
		const { store } = memoryStore();
		await run(llmTranslator().translator, store, cuesOf(10)).done;
		const again = llmTranslator();
		await run(again.translator, store, cuesOf(12)).done;
		expect(again.prepares).toEqual([]);
		expect(again.contexts[0]?.prep).toEqual(PREP);
	});

	it("подготовка не удалась — переводим без неё и в кэш её не пишем", async () => {
		const { translator, contexts } = llmTranslator(() =>
			Promise.reject(new Error("невалидно")),
		);
		const { store, rows } = memoryStore();
		expect(await run(translator, store, cuesOf(3)).done).toMatchObject({
			translated: 3,
		});
		expect(contexts[0]?.prep).toBeUndefined();
		expect(rows.get(KEY)?.synopsis).toBeUndefined();
	});

	it("серия (videoKey) уходит в подготовку и в каждую пачку: по ней фон пишет usage", async () => {
		const scopes: unknown[] = [];
		const { translator, contexts } = llmTranslator();
		const prepare = translator.prepare;
		translator.prepare = (cues, signal, scope) => {
			scopes.push(scope);
			return prepare ? prepare(cues, signal, scope) : Promise.resolve(PREP);
		};
		await translateTrack({
			translator,
			store: memoryStore().store,
			trackKey: TRACK,
			videoKey: "youtube:abc",
			cues: cuesOf(60),
			signal: new AbortController().signal,
			onCues: () => {},
		});
		expect(scopes).toEqual([{ videoKey: "youtube:abc" }]);
		expect(contexts.map((c) => c?.videoKey)).toEqual([
			"youtube:abc",
			"youtube:abc",
		]);
	});

	it("переводчик без подготовки (Chrome) — prepare не нужен", async () => {
		const { translator, calls } = fakeTranslator();
		const { store, rows } = memoryStore();
		await run(translator, store, cuesOf(3)).done;
		expect(calls).toHaveLength(1);
		expect(rows.get(KEY)?.synopsis).toBeUndefined();
	});
});

function fakePack(availability: PackAvailability) {
	const { translator, calls } = fakeTranslator();
	let finish: (() => void) | null = null;
	const progress: ((p: number) => void)[] = [];
	const pack: TranslatorPack = {
		availability: async () => availability,
		open: async () => translator,
		install: vi.fn((_pair: LangPair, onProgress: (p: number) => void) => {
			progress.push(onProgress);
			return new Promise<Translator>((resolve) => {
				finish = () => resolve(translator);
			});
		}),
	};
	return {
		pack,
		calls,
		progress: (p: number) => {
			for (const cb of progress) cb(p);
		},
		finish: () => finish?.(),
	};
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("createTranslation", () => {
	it("пакет есть: дорожка переводится, переводы в сигнале", async () => {
		const { pack, calls } = fakePack("available");
		const t = createTranslation({ pack, store: memoryStore().store });
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		expect(t.status.value).toEqual({ kind: "ready" });
		expect(calls).toHaveLength(1);
		expect(t.translations.value.get("2")?.ru).toBe("ru line 2");
	});

	it("пакет надо скачать: без жеста не качаем; жест — прогресс, потом перевод", async () => {
		const p = fakePack("downloadable");
		const t = createTranslation({ pack: p.pack, store: memoryStore().store });
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		expect(t.status.value).toEqual({
			kind: "needs-download",
			pair: { from: "en", to: "ru" },
		});
		expect(p.pack.install).not.toHaveBeenCalled();

		t.gesture();
		t.gesture();
		expect(p.pack.install).toHaveBeenCalledTimes(1);
		p.progress(0.4);
		expect(t.status.value).toEqual({
			kind: "downloading",
			progress: 0.4,
			pair: { from: "en", to: "ru" },
		});
		expect(p.calls).toHaveLength(0);

		p.finish();
		await flush();
		expect(t.status.value).toEqual({ kind: "ready" });
		expect(p.calls).toHaveLength(1);
	});

	it("клик до дорожки (кнопка только включает) — качаем пакет языка видео, а не английского", async () => {
		const p = pairPack({ "de-ru": "downloadable", "en-ru": "downloadable" });
		const t = createTranslation({ pack: p.pack, store: memoryStore().store });
		await flush();
		t.gesture();
		expect(p.pack.install).not.toHaveBeenCalled();
		t.setTrack({ trackKey: DE, cues: cuesOf(3) });
		await flush();
		expect(p.pack.install).toHaveBeenCalledTimes(1);
		expect(p.pack.install).toHaveBeenCalledWith(
			{ from: "de", to: "ru" },
			expect.any(Function),
		);
	});

	it("клик до дорожки грузинского видео: Chrome пару не переводит — не качаем ничего", async () => {
		const p = pairPack({ "ka-ru": "unsupported", "en-ru": "downloadable" });
		const t = createTranslation({ pack: p.pack, store: memoryStore().store });
		await flush();
		t.gesture();
		t.setTrack({ trackKey: "youtube:abc:ka.asr", cues: cuesOf(3) });
		await flush();
		expect(p.pack.install).not.toHaveBeenCalled();
	});

	it("«Download» до дорожки — пара названа на плашке, качаем её сразу", async () => {
		const p = fakePack("downloadable");
		const t = createTranslation({ pack: p.pack, store: memoryStore().store });
		await flush();
		t.gesture({ now: true });
		expect(p.pack.install).toHaveBeenCalledTimes(1);
		expect(t.status.value).toMatchObject({ kind: "downloading" });
		p.finish();
		await flush();
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		expect(p.calls).toHaveLength(1);
	});

	it("дорожка пришла, когда жест уже остыл, — без нового клика не качаем", async () => {
		const p = pairPack({ "de-ru": "downloadable", "en-ru": "downloadable" });
		const t = createTranslation({ pack: p.pack, store: memoryStore().store });
		await flush();
		const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			t.gesture();
			clock.mockReturnValue(1_006_000);
			t.setTrack({ trackKey: DE, cues: cuesOf(3) });
			await flush();
			expect(p.pack.install).not.toHaveBeenCalled();
			t.gesture();
			expect(p.pack.install).toHaveBeenCalledTimes(1);
		} finally {
			clock.mockRestore();
		}
	});

	it("проход закончен — `settled`; сменилась дорожка — снова нет", async () => {
		const { pack } = fakePack("available");
		const t = createTranslation({ pack, store: memoryStore().store });
		expect(t.settled.value).toBe(false);
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		expect(t.settled.value).toBe(false);
		await flush();
		expect(t.settled.value).toBe(true);
		t.setTrack(null);
		expect(t.settled.value).toBe(false);
	});

	it("недоступен — жест ничего не делает", async () => {
		const p = fakePack("unavailable");
		const t = createTranslation({ pack: p.pack, store: memoryStore().store });
		await flush();
		t.gesture();
		expect(t.status.value).toEqual({ kind: "unavailable" });
		expect(p.pack.install).not.toHaveBeenCalled();
	});

	it("setTrack(null) — перевод останавливается, переводы сброшены", async () => {
		const { pack } = fakePack("available");
		const { store, rows } = memoryStore();
		const t = createTranslation({ pack, store });
		await flush();
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		t.setTrack(null);
		await flush();
		expect(rows.size).toBe(0);
		expect(t.translations.value.size).toBe(0);
	});

	it("новая дорожка — переводы прошлой не остаются", async () => {
		const { pack } = fakePack("available");
		const t = createTranslation({ pack, store: memoryStore().store });
		await flush();
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		t.setTrack({ trackKey: "youtube:other:en.human", cues: cuesOf(1) });
		await flush();
		expect([...t.translations.value.keys()]).toEqual(["0"]);
	});
});

// Облачный переводчик с ключом: info как у настоящего, ответ помечен «claude».
function cloudTranslator(fail?: Error) {
	const calls: string[][] = [];
	const translator: Translator = {
		info: {
			provider: "cloud",
			model: "c",
			promptVersion: 1,
			kind: "cloud",
			label: "Claude",
		},
		translateBatch: async (cues) => {
			calls.push(cues.map((c) => c.id));
			if (fail) throw fail;
			return { items: cues.map((c) => ({ id: c.id, ru: `claude ${c.text}` })) };
		},
	};
	return { translator, calls };
}

// Пакет Chrome по парам (Я3): доступность — по `pairKey`, по умолчанию available; перевод — `<to> …`,
// ключ кэша — как у настоящего.
function pairPack(states: Record<string, PackAvailability> = {}, mb?: number) {
	const asked: string[] = [];
	const calls: string[] = [];
	const finishers: (() => void)[] = [];
	const translator = (pair: LangPair): Translator => ({
		info: chromeInfo(pair),
		translateBatch: async (cues) => {
			calls.push(pairKey(pair));
			return {
				items: cues.map((c) => ({ id: c.id, ru: `${pair.to} ${c.text}` })),
			};
		},
	});
	const pack: TranslatorPack = {
		availability: vi.fn(async (pair: LangPair) => {
			asked.push(pairKey(pair));
			return states[pairKey(pair)] ?? "available";
		}),
		open: async (pair) => translator(pair),
		install: vi.fn(
			(pair: LangPair, _onProgress: (p: number) => void) =>
				new Promise<Translator>((resolve) => {
					finishers.push(() => resolve(translator(pair)));
				}),
		),
		...(mb !== undefined && { downloadMb: async () => mb }),
	};
	return {
		pack,
		asked,
		calls,
		finish: () => {
			for (const f of finishers.splice(0)) f();
		},
	};
}

const DE = "youtube:abc:de.human";

describe("createTranslation: Chrome на любой паре (Я3)", () => {
	it("немецкая дорожка, значения по-русски — Chrome de→ru, кэш под его ключом", async () => {
		const p = pairPack();
		const { store, rows } = memoryStore();
		const t = createTranslation({ pack: p.pack, store });
		t.setTrack({ trackKey: DE, cues: cuesOf(3) });
		await flush();
		expect(t.status.value).toEqual({ kind: "ready" });
		expect(p.calls).toEqual(["de-ru"]);
		expect(t.translations.value.get("0")?.ru).toBe("ru line 0");
		expect([...rows.keys()]).toEqual([`${DE}:chrome:de-ru:1`]);
	});

	it("значения по-английски — Chrome de→en", async () => {
		const p = pairPack();
		const { store, rows } = memoryStore();
		const choice = signal<TranslatorChoice>({ kind: "pack", to: "en" });
		const t = createTranslation({ pack: p.pack, store, choice });
		t.setTrack({ trackKey: DE, cues: cuesOf(3) });
		await flush();
		expect(t.status.value).toEqual({ kind: "ready" });
		expect(t.translations.value.get("0")?.ru).toBe("en line 0");
		expect([...rows.keys()]).toEqual([`${DE}:chrome:de-en:1`]);
	});

	it("английская дорожка, значения по-английски — «нужен ключ» Gemini, Chrome не спрашиваем", async () => {
		const p = pairPack();
		const choice = signal<TranslatorChoice>({ kind: "pack", to: "en" });
		const t = createTranslation({
			pack: p.pack,
			store: memoryStore().store,
			choice,
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		expect(t.status.value).toEqual({ kind: "needs-key", vendor: "Gemini" });
		expect(p.asked).toEqual([]);
		expect(p.calls).toEqual([]);
	});

	it("пару Chrome не переводит — «нужен ключ» с её названием, в кэш ничего", async () => {
		const p = pairPack({ "ka-ru": "unsupported" });
		const { store, rows } = memoryStore();
		const t = createTranslation({ pack: p.pack, store });
		t.setTrack({ trackKey: "youtube:abc:ka.human", cues: cuesOf(3) });
		await flush();
		expect(t.status.value).toEqual({
			kind: "needs-key",
			vendor: "Gemini",
			pair: { from: "ka", to: "ru" },
		});
		t.gesture();
		expect(p.pack.install).not.toHaveBeenCalled();
		expect(rows.size).toBe(0);
	});

	it("пакет пары надо скачать — статус называет пару и размер; жест качает именно её", async () => {
		const p = pairPack({ "de-ru": "downloadable" }, 160);
		const t = createTranslation({ pack: p.pack, store: memoryStore().store });
		t.setTrack({ trackKey: DE, cues: cuesOf(3) });
		await flush();
		expect(t.status.value).toEqual({
			kind: "needs-download",
			pair: { from: "de", to: "ru" },
			mb: 160,
		});
		t.gesture();
		expect(p.pack.install).toHaveBeenCalledWith(
			{ from: "de", to: "ru" },
			expect.any(Function),
		);
		expect(t.status.value).toEqual({
			kind: "downloading",
			progress: 0,
			pair: { from: "de", to: "ru" },
		});
		p.finish();
		await flush();
		expect(t.status.value).toEqual({ kind: "ready" });
		expect(p.calls).toEqual(["de-ru"]);
	});

	it("сменилось видео (en → de) — пакет новой пары проверяется заново, перевод — им", async () => {
		const p = pairPack();
		const t = createTranslation({ pack: p.pack, store: memoryStore().store });
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		t.setTrack({ trackKey: DE, cues: cuesOf(3) });
		await flush();
		expect(p.asked).toEqual(["en-ru", "de-ru"]);
		expect(p.calls).toEqual(["en-ru", "de-ru"]);
		expect(t.translations.value.get("0")?.ru).toBe("ru line 0");
	});

	it("опоздавший ответ прежней пары статус не меняет", async () => {
		let answer: (a: PackAvailability) => void = () => {};
		const p = pairPack();
		p.pack.availability = vi.fn((pair: LangPair) =>
			pairKey(pair) === "en-ru"
				? new Promise<PackAvailability>((r) => {
						answer = r;
					})
				: Promise.resolve<PackAvailability>("available"),
		);
		const t = createTranslation({ pack: p.pack, store: memoryStore().store });
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		t.setTrack({ trackKey: DE, cues: cuesOf(3) });
		await flush();
		expect(t.status.value).toEqual({ kind: "ready" });
		answer("unsupported");
		await flush();
		expect(t.status.value).toEqual({ kind: "ready" });
		expect(p.calls).toEqual(["de-ru"]);
	});

	it("облачный на английской дорожке — как раньше; запасной — Chrome en→ru", async () => {
		const p = pairPack();
		const cloud = cloudTranslator(new Error("boom"));
		const t = createTranslation({
			pack: p.pack,
			store: memoryStore().store,
			choice: signal<TranslatorChoice>({
				kind: "cloud",
				translator: cloud.translator,
			}),
			retry: { sleep: async () => {} },
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await vi.waitFor(() => expect(t.translations.value.size).toBe(3));
		expect(t.status.value).toEqual({ kind: "ready", by: "Claude" });
		expect(p.calls).toEqual(["en-ru"]);
	});
});

// Облачный на любой паре (Я4a): переводчик пары — `forLang(язык дорожки)`, `info` — как у настоящего
// выбора (`pairInfo`); перевод — `claude <пара> <строка>`.
function pairedCloud(to: LangCode = "ru", fail?: () => Error | undefined) {
	const calls: string[] = [];
	const made = new Map<string, Translator>();
	const base = cloudTranslator().translator.info;
	let hold: Promise<void> | null = null;
	const make = (info: TranslatorInfo): Translator => {
		const id = JSON.stringify(info);
		let t = made.get(id);
		if (!t) {
			const pair = `${info.from ?? "en"}-${info.lang ?? "ru"}`;
			t = {
				info,
				translateBatch: async (cues) => {
					calls.push(pair);
					if (pair === "en-ru" && hold) await hold;
					const error = fail?.();
					if (error) throw error;
					return {
						items: cues.map((c) => ({
							id: c.id,
							ru: `claude ${pair} ${c.text}`,
						})),
					};
				},
			};
			made.set(id, t);
		}
		return t;
	};
	return {
		calls,
		/** Задержать ответы пары `en → ru`, пока не вызовут `release`. */
		holdEnglish() {
			let release = () => {};
			hold = new Promise((r) => {
				release = r;
			});
			return release;
		},
		choice: (
			confirm = false,
		): Extract<TranslatorChoice, { kind: "cloud" }> => ({
			kind: "cloud",
			translator: make(pairInfo(base, { from: "en", to })),
			forLang: (from) => make(pairInfo(base, { from, to })),
			confirm,
		}),
	};
}

describe("createTranslation: облачный на любой паре (Я4a)", () => {
	it("немецкая дорожка, значения по-русски — переводит облачный de→ru, Chrome не зовём", async () => {
		const p = pairPack();
		const cloud = pairedCloud();
		const { store, rows } = memoryStore();
		const t = createTranslation({
			pack: p.pack,
			store,
			choice: signal(cloud.choice()),
		});
		t.setTrack({ trackKey: DE, cues: cuesOf(3) });
		await flush();
		expect(t.status.value).toEqual({ kind: "ready", by: "Claude" });
		expect(cloud.calls).toEqual(["de-ru"]);
		expect(p.calls).toEqual([]);
		expect(t.translations.value.get("0")?.ru).toBe("claude de-ru line 0");
		expect([...rows.keys()]).toEqual([`${DE}:cloud:c:1:ru`]);
	});

	it("испанская дорожка, значения по-английски — es→en, свой ключ", async () => {
		const cloud = pairedCloud("en");
		const { store, rows } = memoryStore();
		const t = createTranslation({
			pack: pairPack().pack,
			store,
			choice: signal(cloud.choice()),
		});
		t.setTrack({ trackKey: "youtube:abc:es.human", cues: cuesOf(3) });
		await flush();
		expect(cloud.calls).toEqual(["es-en"]);
		expect([...rows.keys()]).toEqual(["youtube:abc:es.human:cloud:c:1:en"]);
	});

	it("английская дорожка — прежний переводчик и прежний ключ", async () => {
		const cloud = pairedCloud();
		const { store, rows } = memoryStore();
		const t = createTranslation({
			pack: pairPack().pack,
			store,
			choice: signal(cloud.choice()),
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		expect(cloud.calls).toEqual(["en-ru"]);
		expect([...rows.keys()]).toEqual([`${TRACK}:cloud:c:1`]);
	});

	it("Chrome пару не переводит (ka) — облачный всё равно переводит", async () => {
		const p = pairPack({ "ka-ru": "unsupported" });
		const cloud = pairedCloud();
		const { store, rows } = memoryStore();
		const t = createTranslation({
			pack: p.pack,
			store,
			choice: signal(cloud.choice()),
		});
		t.setTrack({ trackKey: "youtube:abc:ka.human", cues: cuesOf(3) });
		await flush();
		expect(t.status.value).toEqual({ kind: "ready", by: "Claude" });
		expect(t.translations.value.size).toBe(3);
		expect([...rows.keys()]).toEqual(["youtube:abc:ka.human:cloud:c:1:ru"]);
	});

	it("облачный не справился на немецкой — запасной Chrome той же пары", async () => {
		const p = pairPack();
		const cloud = pairedCloud("ru", () => new Error("boom"));
		const t = createTranslation({
			pack: p.pack,
			store: memoryStore().store,
			choice: signal(cloud.choice()),
			retry: { sleep: async () => {} },
		});
		t.setTrack({ trackKey: DE, cues: cuesOf(3) });
		await vi.waitFor(() => expect(t.translations.value.size).toBe(3));
		expect(t.translations.value.get("0")?.ru).toBe("ru line 0");
		expect(p.calls).toContain("de-ru");
		expect(p.calls).not.toContain("en-ru");
	});

	it("вопрос о цене на немецкой: спрашивает, «да» — облачный; пакета нет — всё равно вопрос", async () => {
		const p = pairPack({ "de-ru": "downloadable" });
		const cloud = pairedCloud();
		const t = createTranslation({
			pack: p.pack,
			store: memoryStore().store,
			choice: signal(cloud.choice(true)),
		});
		t.setTrack({ trackKey: DE, cues: cuesOf(3) });
		await flush();
		expect(t.status.value.kind).toBe("confirm");
		expect(cloud.calls).toEqual([]);
		t.answer(true);
		await flush();
		expect(t.status.value).toEqual({ kind: "ready", by: "Claude" });
		expect(cloud.calls).toEqual(["de-ru"]);
	});

	it("немецкую облачный уже переводил — по ключу пары не спрашиваем", async () => {
		const cloud = pairedCloud();
		const { store } = memoryStore();
		const head = headOf(DE, cloud.choice().forLang?.("de").info ?? INFO);
		await store.putPrepared(head, {
			glossary: [],
			characters: [],
			synopsis: "",
		});
		const t = createTranslation({
			pack: pairPack().pack,
			store,
			choice: signal(cloud.choice(true)),
		});
		t.setTrack({ trackKey: DE, cues: cuesOf(3) });
		await flush();
		expect(head.key).toBe(`${DE}:cloud:c:1:ru`);
		expect(t.status.value).toEqual({ kind: "ready", by: "Claude" });
	});

	it("сменилось видео (en → de) посреди перевода — опоздавший ответ en не пишется", async () => {
		const cloud = pairedCloud();
		const release = cloud.holdEnglish();
		const { store, rows } = memoryStore();
		const t = createTranslation({
			pack: pairPack().pack,
			store,
			choice: signal(cloud.choice()),
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		t.setTrack({ trackKey: DE, cues: cuesOf(3) });
		await flush();
		release();
		await flush();
		expect(cloud.calls).toEqual(["en-ru", "de-ru"]);
		expect(t.translations.value.get("0")?.ru).toBe("claude de-ru line 0");
		expect([...rows.keys()]).toEqual([`${DE}:cloud:c:1:ru`]);
	});

	it("русская дорожка, значения по-русски — пересказ облачным, бесплатного нет", async () => {
		const cloud = pairedCloud();
		const t = createTranslation({
			pack: pairPack().pack,
			store: memoryStore().store,
			choice: signal(cloud.choice(true)),
		});
		t.setTrack({ trackKey: "youtube:abc:ru.human", cues: cuesOf(3) });
		await flush();
		expect(t.status.value).toMatchObject({ kind: "confirm", noFree: true });
		t.answer(true);
		await flush();
		expect(cloud.calls).toEqual(["ru-ru"]);
	});
});

describe("createTranslation: переводчик из настроек", () => {
	it("настройки ещё читаются — ничего не переводим, статус «проверяем»", async () => {
		const { pack, calls } = fakePack("available");
		const choice = signal<TranslatorChoice>({ kind: "loading" });
		const t = createTranslation({ pack, store: memoryStore().store, choice });
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		expect(t.status.value).toEqual({ kind: "checking" });
		expect(calls).toHaveLength(0);
	});

	it("Claude с ключом: переводит он, кэш под его ключом, в меню — его имя", async () => {
		const { pack, calls } = fakePack("available");
		const cloud = cloudTranslator();
		const { store, rows } = memoryStore();
		const choice = signal<TranslatorChoice>({
			kind: "cloud",
			translator: cloud.translator,
		});
		const t = createTranslation({ pack, store, choice });
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		expect(t.status.value).toEqual({ kind: "ready", by: "Claude" });
		expect(calls).toHaveLength(0);
		expect(cloud.calls).toHaveLength(1);
		expect(t.translations.value.get("1")?.ru).toBe("claude line 1");
		expect([...rows.keys()]).toEqual([`${TRACK}:cloud:c:1`]);
	});

	it("Claude без ключа — «нужен ключ», ничего не переводим, жест не качает пакет", async () => {
		const p = fakePack("downloadable");
		const choice = signal<TranslatorChoice>({ kind: "needs-key" });
		const t = createTranslation({
			pack: p.pack,
			store: memoryStore().store,
			choice,
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		t.gesture();
		expect(t.status.value).toEqual({ kind: "needs-key" });
		expect(p.pack.install).not.toHaveBeenCalled();
		expect(p.calls).toHaveLength(0);
	});

	it("чей ключ и короткое имя провайдера доходят до статуса: меню и подсказки берут их оттуда", async () => {
		const { pack } = fakePack("available");
		const choice = signal<TranslatorChoice>({
			kind: "needs-key",
			vendor: "Gemini",
		});
		const t = createTranslation({ pack, store: memoryStore().store, choice });
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		expect(t.status.value).toEqual({ kind: "needs-key", vendor: "Gemini" });

		const named = (fail?: Error): Translator => ({
			info: {
				provider: "gemini",
				model: "g",
				promptVersion: 1,
				kind: "cloud",
				label: "Gemini 3.5 Flash-Lite",
				name: "Gemini",
				vendor: "Gemini",
			},
			translateBatch: async (cues) => {
				if (fail) throw fail;
				return { items: cues.map((c) => ({ id: c.id, ru: c.text })) };
			},
		});
		choice.value = { kind: "cloud", translator: named() };
		await flush();
		expect(t.status.value).toEqual({
			kind: "ready",
			by: "Gemini 3.5 Flash-Lite",
			name: "Gemini",
		});

		t.setTrack({ trackKey: `${TRACK}:2`, cues: cuesOf(3) });
		choice.value = {
			kind: "cloud",
			translator: named(Object.assign(new Error("401"), { status: 401 })),
		};
		await flush();
		expect(t.status.value).toEqual({ kind: "bad-key", vendor: "Gemini" });
	});

	it("смена на лету Chrome → Claude: переводы сброшены, дорожка переводится заново", async () => {
		const { pack, calls } = fakePack("available");
		const cloud = cloudTranslator();
		const choice = signal<TranslatorChoice>({ kind: "pack" });
		const t = createTranslation({ pack, store: memoryStore().store, choice });
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		expect(t.translations.value.get("0")?.ru).toBe("ru line 0");
		expect(calls).toHaveLength(1);

		choice.value = { kind: "cloud", translator: cloud.translator };
		expect(t.translations.value.size).toBe(0);
		await flush();
		expect(cloud.calls).toHaveLength(1);
		expect(t.translations.value.get("0")?.ru).toBe("claude line 0");

		choice.value = { kind: "pack" };
		await flush();
		// Chrome-перевод уже в кэше: переводчик не зовём.
		expect(calls).toHaveLength(1);
		expect(t.translations.value.get("0")?.ru).toBe("ru line 0");
	});

	it("смена посреди перевода — старая работа отменена", async () => {
		const { pack } = fakePack("available");
		let seen: AbortSignal | undefined;
		const slow: Translator = {
			info: { provider: "slow", model: "s", promptVersion: 1, kind: "cloud" },
			translateBatch: (_cues, signal) => {
				seen = signal;
				return new Promise(() => {});
			},
		};
		const choice = signal<TranslatorChoice>({
			kind: "cloud",
			translator: slow,
		});
		const t = createTranslation({ pack, store: memoryStore().store, choice });
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		expect(seen?.aborted).toBe(false);
		choice.value = { kind: "pack" };
		expect(seen?.aborted).toBe(true);
	});

	it("401 — «ключ не подошёл», перевод остановлен; новый ключ — пробуем снова", async () => {
		const { pack } = fakePack("available");
		const bad = cloudTranslator(
			Object.assign(new Error("401"), { status: 401 }),
		);
		const choice = signal<TranslatorChoice>({
			kind: "cloud",
			translator: bad.translator,
		});
		const t = createTranslation({ pack, store: memoryStore().store, choice });
		t.setTrack({ trackKey: TRACK, cues: cuesOf(120) });
		await flush();
		expect(t.status.value).toEqual({ kind: "bad-key" });
		// Первая пачка упала — остальные не шлём.
		expect(bad.calls).toHaveLength(1);

		const good = cloudTranslator();
		choice.value = { kind: "cloud", translator: good.translator };
		await flush();
		expect(t.status.value).toEqual({ kind: "ready", by: "Claude" });
		expect(good.calls).toHaveLength(3);
	});

	it("другая ошибка пачки ключ не винит: повторы, потом запасной Chrome", async () => {
		const { pack, calls } = fakePack("available");
		const flaky = cloudTranslator(
			Object.assign(new Error("500"), { status: 500 }),
		);
		const choice = signal<TranslatorChoice>({
			kind: "cloud",
			translator: flaky.translator,
		});
		const t = createTranslation({
			pack,
			store: memoryStore().store,
			choice,
			// Повторы пачки — сразу; новый проход дорожки (15 с и дольше) — никогда.
			retry: { sleep: (ms) => (ms < 15_000 ? Promise.resolve() : never()) },
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(60) });
		await vi.waitFor(() => expect(t.translations.value.size).toBe(60));
		expect(t.status.value).toEqual({ kind: "ready", by: "Claude" });
		// Первая пачка — попытка и 2 повтора; вторую облаку не шлём: оно уже подвело.
		expect(flaky.calls).toHaveLength(3);
		expect(calls).toHaveLength(2);
		expect(t.translations.value.get("0")).toEqual({
			ru: "ru line 0",
			idioms: [],
			fallback: "network",
		});
	});
});

// Очередь (F4 «Приоритет очереди»): 300 фраз по 1 с — 6 пачек по 50 с.
describe("translateTrack: очередь и параллельность", () => {
	const firstIds = (calls: string[][]) => calls.map((c) => Number(c[0]) / 50);

	it("с пачки текущего момента вперёд, потом назад", async () => {
		const { translator, calls } = fakeTranslator();
		const { store } = memoryStore();
		await translateTrack({
			translator,
			store,
			trackKey: TRACK,
			cues: cuesOf(300),
			signal: new AbortController().signal,
			onCues: () => {},
			position: () => 120_000,
		});
		expect(firstIds(calls)).toEqual([2, 3, 4, 5, 1, 0]);
	});

	it("перемотка перестраивает очередь: следующей идёт пачка нового места", async () => {
		let at = 0;
		const calls: string[][] = [];
		const translator: Translator = {
			info: INFO,
			translateBatch: async (cues) => {
				calls.push(cues.map((c) => c.id));
				// Пока переводится первая пачка, пользователь перематывает в середину.
				if (calls.length === 1) at = 160_000;
				return { items: cues.map((c) => ({ id: c.id, ru: "ru" })) };
			},
		};
		const { store } = memoryStore();
		const result = await translateTrack({
			translator,
			store,
			trackKey: TRACK,
			cues: cuesOf(300),
			signal: new AbortController().signal,
			onCues: () => {},
			position: () => at,
		});
		expect(firstIds(calls)).toEqual([0, 3, 4, 5, 2, 1]);
		expect(result.translated).toBe(300);
	});

	it("границы пачек — по всей дорожке: при докачке уходят только недостающие фразы", async () => {
		const { store } = memoryStore();
		await store.putTranslated(
			{
				key: KEY,
				trackKey: TRACK,
				provider: "fake",
				model: "m",
				promptVersion: 1,
			},
			Object.fromEntries(
				Array.from({ length: 10 }, (_, i) => [
					String(i),
					{ ru: "старое", idioms: [] },
				]),
			),
			{ range: ["0", "9"], status: "done" },
		);
		const { translator, calls } = fakeTranslator();
		await run(translator, store, cuesOf(120)).done;
		expect(calls.map((c) => [c[0], c.at(-1)])).toEqual([
			["10", "49"],
			["50", "99"],
			["100", "119"],
		]);
	});

	it("parallel: 3 — в полёте не больше трёх пачек, переведено всё", async () => {
		let inFlight = 0;
		let most = 0;
		const translator: Translator = {
			info: { ...INFO, parallel: 3 },
			translateBatch: async (cues) => {
				most = Math.max(most, ++inFlight);
				await new Promise((r) => setTimeout(r, 1));
				inFlight--;
				return { items: cues.map((c) => ({ id: c.id, ru: "ru" })) };
			},
		};
		const { store, rows } = memoryStore();
		expect(await run(translator, store, cuesOf(300)).done).toEqual({
			cached: 0,
			translated: 300,
			fallback: 0,
			failed: 0,
		});
		expect(most).toBe(3);
		expect(rows.get(KEY)?.batches).toHaveLength(6);
	});

	// Живой Netflix, 27.10.2026: «Да» до перемотки — три пачки Claude ушли с начала серии, а
	// строка на экране ждала, пока освободится воркер, и ещё свою пачку.
	describe("пачка текущего места, пока все воркеры заняты", () => {
		// Пачки висят, пока тест не отпустит: `release()` отвечает на все в полёте.
		function stuckTranslator(parallel: number) {
			const calls: string[][] = [];
			const waiting: (() => void)[] = [];
			let inFlight = 0;
			let most = 0;
			const translator: Translator = {
				info: { ...INFO, parallel },
				translateBatch: async (cues) => {
					calls.push(cues.map((c) => c.id));
					most = Math.max(most, ++inFlight);
					await new Promise<void>((r) => waiting.push(r));
					inFlight--;
					return { items: cues.map((c) => ({ id: c.id, ru: "ru" })) };
				},
			};
			const release = () => {
				for (const r of waiting.splice(0)) r();
			};
			return { translator, calls, release, most: () => most };
		}

		it("перемотка в середину — её пачка уходит сразу, сверх parallel", async () => {
			let at = 0;
			const t = stuckTranslator(3);
			const { done } = run(
				t.translator,
				memoryStore().store,
				cuesOf(300),
				undefined,
				() => at,
			);
			await vi.waitFor(() => expect(firstIds(t.calls)).toEqual([0, 1, 2]));
			at = 160_000;
			await vi.waitFor(() => expect(firstIds(t.calls)).toEqual([0, 1, 2, 3]));
			expect(t.most()).toBe(4);
			// Лишняя одна: следующая перемотка ждёт, пока сверхпачка не ответит.
			at = 260_000;
			await new Promise((r) => setTimeout(r, 2 * RUSH_MS));
			expect(t.calls).toHaveLength(4);
			while ((await Promise.race([done, flush().then(() => null)])) === null)
				t.release();
			expect(t.most()).toBe(4);
			expect(new Set(firstIds(t.calls))).toEqual(new Set([0, 1, 2, 3, 4, 5]));
			expect(t.calls).toHaveLength(6);
		});

		it("без перемотки лишних пачек нет", async () => {
			const t = stuckTranslator(3);
			const { done } = run(
				t.translator,
				memoryStore().store,
				cuesOf(300),
				undefined,
				() => 0,
			);
			await vi.waitFor(() => expect(t.calls).toHaveLength(3));
			await new Promise((r) => setTimeout(r, 2 * RUSH_MS));
			expect(t.most()).toBe(3);
			while ((await Promise.race([done, flush().then(() => null)])) === null)
				t.release();
			expect(t.most()).toBe(3);
		});

		it("одна пачка за раз (бесплатный Gemini) — сверх лимита не шлём", async () => {
			let at = 0;
			const t = stuckTranslator(1);
			const { done } = run(
				t.translator,
				memoryStore().store,
				cuesOf(300),
				undefined,
				() => at,
			);
			await vi.waitFor(() => expect(t.calls).toHaveLength(1));
			at = 160_000;
			await new Promise((r) => setTimeout(r, 2 * RUSH_MS));
			expect(t.calls).toHaveLength(1);
			t.release();
			await vi.waitFor(() => expect(firstIds(t.calls)).toEqual([0, 3]));
			while ((await Promise.race([done, flush().then(() => null)])) === null)
				t.release();
		});
	});

	it("отмена при параллельных пачках гасит все и новых не берёт", async () => {
		const abort = new AbortController();
		const signals: AbortSignal[] = [];
		const translator: Translator = {
			info: { ...INFO, parallel: 3 },
			translateBatch: (_cues, signal) => {
				if (signal) signals.push(signal);
				return new Promise((_, reject) =>
					signal?.addEventListener("abort", () => reject(signal.reason)),
				);
			},
		};
		const { done } = run(
			translator,
			memoryStore().store,
			cuesOf(300),
			abort.signal,
		);
		await flush();
		expect(signals).toHaveLength(3);
		abort.abort();
		expect(await done).toEqual({
			cached: 0,
			translated: 0,
			fallback: 0,
			failed: 0,
		});
		expect(signals).toHaveLength(3);
		expect(signals.every((s) => s.aborted)).toBe(true);
	});
});

// Подтверждение платного перевода (F4, решение 26.10.2026): до ответа не переводит никто,
// «да» — Claude, «нет» — Chrome.
describe("createTranslation: подтверждение платного перевода", () => {
	const CLOUD_KEY = `${TRACK}:cloud:c:1`;
	const asking = (cloud: Translator) =>
		signal<TranslatorChoice>({
			kind: "cloud",
			translator: cloud,
			confirm: true,
		});

	it("«спрашивать», кэша нет — вопрос с оценкой, 0 запросов к Claude и Chrome", async () => {
		const p = fakePack("available");
		const cloud = cloudTranslator();
		const t = createTranslation({
			pack: p.pack,
			store: memoryStore().store,
			choice: asking(cloud.translator),
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(120) });
		await flush();
		expect(t.status.value).toMatchObject({
			kind: "confirm",
			by: "Claude",
			cost: { tokens: 120 * 100 },
		});
		expect(cloud.calls).toHaveLength(0);
		expect(p.calls).toHaveLength(0);
		expect(t.translations.value.size).toBe(0);
	});

	it("оценка в долларах — по цене провайдера", async () => {
		const cloud = cloudTranslator();
		const priced: Translator = {
			...cloud.translator,
			info: {
				...cloud.translator.info,
				price: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
			},
		};
		const t = createTranslation({
			pack: fakePack("available").pack,
			store: memoryStore().store,
			choice: asking(priced),
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(374) });
		await flush();
		const state = t.status.value;
		expect(state.kind === "confirm" && state.cost.usd).toBeCloseTo(0.0118, 3);
	});

	it("«да» — переводит Claude, Chrome не зовём", async () => {
		const p = fakePack("available");
		const cloud = cloudTranslator();
		const t = createTranslation({
			pack: p.pack,
			store: memoryStore().store,
			choice: asking(cloud.translator),
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		t.answer(true);
		await flush();
		expect(t.status.value).toEqual({ kind: "ready", by: "Claude" });
		expect(cloud.calls).toHaveLength(1);
		expect(p.calls).toHaveLength(0);
		expect(t.translations.value.get("0")?.ru).toBe("claude line 0");
	});

	it("«нет» — переводит Chrome, Claude не зовём", async () => {
		const p = fakePack("available");
		const cloud = cloudTranslator();
		const { store, rows } = memoryStore();
		const t = createTranslation({
			pack: p.pack,
			store,
			choice: asking(cloud.translator),
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		t.answer(false);
		await flush();
		expect(t.status.value).toEqual({ kind: "ready" });
		expect(p.calls).toHaveLength(1);
		expect(cloud.calls).toHaveLength(0);
		expect([...rows.keys()]).toEqual([KEY]);
	});

	it("«нет» без пакета — клик качает пакет, потом переводит Chrome", async () => {
		const p = fakePack("downloadable");
		const cloud = cloudTranslator();
		const t = createTranslation({
			pack: p.pack,
			store: memoryStore().store,
			choice: asking(cloud.translator),
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		t.answer(false);
		expect(p.pack.install).toHaveBeenCalledTimes(1);
		p.finish();
		await flush();
		expect(p.calls).toHaveLength(1);
		expect(cloud.calls).toHaveLength(0);
	});

	it("пока вопрос открыт, жест пакет не качает", async () => {
		const p = fakePack("downloadable");
		const t = createTranslation({
			pack: p.pack,
			store: memoryStore().store,
			choice: asking(cloudTranslator().translator),
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		t.gesture();
		expect(p.pack.install).not.toHaveBeenCalled();
	});

	it("Claude уже переводил дорожку — без вопроса докачивает недостающее", async () => {
		const { store } = memoryStore();
		await store.putTranslated(
			{
				key: CLOUD_KEY,
				trackKey: TRACK,
				provider: "cloud",
				model: "c",
				promptVersion: 1,
			},
			{ "0": { ru: "claude старое", idioms: [] } },
			{ range: ["0", "0"], status: "done" },
		);
		const cloud = cloudTranslator();
		const t = createTranslation({
			pack: fakePack("available").pack,
			store,
			choice: asking(cloud.translator),
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		expect(t.status.value).toEqual({ kind: "ready", by: "Claude" });
		expect(cloud.calls).toEqual([["1", "2"]]);
	});

	it("«сразу» (confirm: false) — без вопроса", async () => {
		const cloud = cloudTranslator();
		const t = createTranslation({
			pack: fakePack("available").pack,
			store: memoryStore().store,
			choice: signal<TranslatorChoice>({
				kind: "cloud",
				translator: cloud.translator,
				confirm: false,
			}),
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		expect(t.status.value).toEqual({ kind: "ready", by: "Claude" });
		expect(cloud.calls).toHaveLength(1);
	});

	it("следующая серия спрашивает заново и до ответа ничего не шлёт", async () => {
		const p = fakePack("available");
		const cloud = cloudTranslator();
		const t = createTranslation({
			pack: p.pack,
			store: memoryStore().store,
			choice: asking(cloud.translator),
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		t.answer(true);
		await flush();
		expect(cloud.calls).toHaveLength(1);

		t.setTrack(null);
		t.setTrack({ trackKey: "netflix:1002:en.human", cues: cuesOf(2) });
		await flush();
		expect(t.status.value.kind).toBe("confirm");
		expect(cloud.calls).toHaveLength(1);
		expect(p.calls).toHaveLength(0);
	});

	it("«нет» не протекает на следующую серию", async () => {
		const p = fakePack("available");
		const t = createTranslation({
			pack: p.pack,
			store: memoryStore().store,
			choice: asking(cloudTranslator().translator),
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		t.answer(false);
		await flush();
		expect(p.calls).toHaveLength(1);
		t.setTrack({ trackKey: "netflix:1002:en.human", cues: cuesOf(2) });
		await flush();
		expect(t.status.value.kind).toBe("confirm");
		expect(p.calls).toHaveLength(1);
	});

	it("выключили и включили на той же серии — ответ помнится", async () => {
		const cloud = cloudTranslator();
		const t = createTranslation({
			pack: fakePack("available").pack,
			store: memoryStore().store,
			choice: asking(cloud.translator),
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		t.answer(false);
		t.setTrack(null);
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		expect(t.status.value).toEqual({ kind: "ready" });
		expect(cloud.calls).toHaveLength(0);
	});

	it("ответ без вопроса ничего не меняет", async () => {
		const p = fakePack("available");
		const t = createTranslation({
			pack: p.pack,
			store: memoryStore().store,
			choice: signal<TranslatorChoice>({ kind: "pack" }),
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		t.answer(true);
		await flush();
		expect(t.status.value).toEqual({ kind: "ready" });
		expect(p.calls).toHaveLength(1);
	});

	it("галочку сняли, пока вопрос открыт, — Claude переводит сразу", async () => {
		const cloud = cloudTranslator();
		const choice = asking(cloud.translator);
		const t = createTranslation({
			pack: fakePack("available").pack,
			store: memoryStore().store,
			choice,
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		expect(t.status.value.kind).toBe("confirm");
		choice.value = {
			kind: "cloud",
			translator: cloud.translator,
			confirm: false,
		};
		await flush();
		expect(cloud.calls).toHaveLength(1);
	});
});

// Отказы, лимиты, офлайн (F4, этап 9): облачный переводчик по сценарию, запасной — Chrome.
describe("translateTrack: отказ, лимит, сеть — запасной перевод", () => {
	const CLOUD_INFO = {
		provider: "cloud",
		model: "c",
		promptVersion: 1,
		kind: "cloud",
	} as const;
	const CLOUD_KEY = `${TRACK}:cloud:c:1`;
	const limit = (retryAfterMs?: number) =>
		providerError("429", { status: 429, retryAfterMs });
	const offline = () => providerError("Connection error.", { network: true });

	/** Облако: `script(пачка, номер вызова)` — ответ или ошибка; по умолчанию переводит всё. */
	function scripted(
		script: (batch: readonly Cue[], n: number) => BatchOutcome | Error | null,
	) {
		const calls: string[][] = [];
		const translator: Translator = {
			info: CLOUD_INFO,
			translateBatch: async (cues) => {
				calls.push(cues.map((c) => c.id));
				const answer = script(cues, calls.length);
				if (answer instanceof Error) throw answer;
				return (
					answer ?? {
						items: cues.map((c) => ({ id: c.id, ru: `claude ${c.text}` })),
					}
				);
			},
		};
		return { translator, calls };
	}

	function runWith(
		translator: Translator,
		store: TranslationStore,
		cues: Cue[],
		options: { fallback?: Translator | null; online?: () => boolean } = {},
	) {
		const seen: Record<string, CueTranslation>[] = [];
		const slept: number[] = [];
		const errors: unknown[] = [];
		const spare = "fallback" in options ? options.fallback : chrome.translator;
		const done = translateTrack({
			translator,
			store,
			trackKey: TRACK,
			cues,
			signal: new AbortController().signal,
			onCues: (byCue) => seen.push(byCue),
			onError: (error) => errors.push(error),
			fallback: () => spare ?? null,
			retry: {
				online: options.online,
				sleep: async (ms) => void slept.push(ms),
			},
		});
		const latest = () => Object.assign({}, ...seen) as (typeof seen)[number];
		return { done, seen, latest, slept, errors };
	}

	let chrome: ReturnType<typeof fakeTranslator>;
	beforeEach(() => {
		chrome = fakeTranslator();
	});

	it("отказ модели — фразы с отказом переводит Chrome, пометка refusal в кэше и на экране", async () => {
		const cloud = scripted((batch) => ({
			items: batch
				.filter((c) => c.id !== "1")
				.map((c) => ({ id: c.id, ru: `claude ${c.text}` })),
			failed: [{ id: "1", reason: "refusal" }],
		}));
		const { store, rows } = memoryStore();
		const { done, latest } = runWith(cloud.translator, store, cuesOf(3));
		expect(await done).toEqual({
			cached: 0,
			translated: 2,
			fallback: 1,
			failed: 0,
		});
		expect(chrome.calls).toEqual([["1"]]);
		const marked = { ru: "ru line 1", idioms: [], fallback: "refusal" };
		expect(latest()["1"]).toEqual(marked);
		expect(latest()["0"]?.ru).toBe("claude line 0");
		expect(rows.get(CLOUD_KEY)?.byCue["1"]).toEqual(marked);
	});

	it("перегрузка посреди деления пачки — перевод облака остаётся, остальное Chrome и позже облако", async () => {
		const cloud = scripted((batch) => ({
			items: [{ id: "0", ru: "claude line 0" }],
			failed: [
				{ id: "1", reason: "refusal" },
				...batch
					.slice(2)
					.map((c) => ({ id: c.id, reason: "network" as const })),
			],
		}));
		const { store, rows } = memoryStore();
		const { done } = runWith(cloud.translator, store, cuesOf(4));
		expect(await done).toMatchObject({ translated: 1, fallback: 3, later: 2 });
		expect(chrome.calls).toEqual([["1", "2", "3"]]);
		const byCue = rows.get(CLOUD_KEY)?.byCue;
		expect(byCue?.["0"]?.ru).toBe("claude line 0");
		expect(byCue?.["1"]?.fallback).toBe("refusal");
		expect(byCue?.["3"]?.fallback).toBe("network");
	});

	it("мусор вместо JSON — фразы без ответа переводит Chrome с пометкой invalid", async () => {
		const cloud = scripted((batch) => ({
			items: batch
				.filter((c) => c.id !== "2")
				.map((c) => ({ id: c.id, ru: `claude ${c.text}` })),
			failed: [{ id: "0", reason: "invalid" }],
		}));
		const { store, rows } = memoryStore();
		const { done } = runWith(cloud.translator, store, cuesOf(3));
		expect(await done).toMatchObject({ translated: 2, fallback: 1 });
		// «0» модель перевела, хотя и пометила — перевод главнее; «2» — без ответа и без причины.
		expect(chrome.calls).toEqual([["2"]]);
		expect(rows.get(CLOUD_KEY)?.byCue["2"]?.fallback).toBe("invalid");
		expect(rows.get(CLOUD_KEY)?.byCue["0"]?.fallback).toBeUndefined();
	});

	it("429 дважды — ждём по Retry-After и переводит облако, Chrome не зовём", async () => {
		const cloud = scripted((_, n) => (n <= 2 ? limit(3000) : null));
		const { store } = memoryStore();
		const { done, slept } = runWith(cloud.translator, store, cuesOf(3));
		expect(await done).toEqual({
			cached: 0,
			translated: 3,
			fallback: 0,
			failed: 0,
		});
		expect(slept).toEqual([3000, 3000]);
		expect(cloud.calls).toHaveLength(3);
		expect(chrome.calls).toHaveLength(0);
	});

	it("429 всегда — после повторов Chrome с пометкой limit; следующие пачки — без пауз", async () => {
		const cloud = scripted(() => limit());
		const { store, rows } = memoryStore();
		const { done, slept, latest } = runWith(
			cloud.translator,
			store,
			cuesOf(70),
		);
		expect(await done).toEqual({
			cached: 0,
			translated: 0,
			fallback: 70,
			failed: 0,
			later: 70,
		});
		expect(slept).toEqual([1000, 2000, 4000]);
		// Первая пачка — попытка и 3 повтора, вторую облаку не шлём — сразу Chrome.
		expect(cloud.calls.map((c) => c.length)).toEqual([50, 50, 50, 50]);
		expect(latest()["69"]?.fallback).toBe("limit");
		expect(rows.get(CLOUD_KEY)?.byCue["0"]).toEqual({
			ru: "ru line 0",
			idioms: [],
			fallback: "limit",
		});
	});

	it("обрыв сети посреди дорожки — серия переведена до конца, хвост помечен network", async () => {
		// Первая пачка дошла, дальше сети нет.
		const cloud = scripted((_, n) => (n === 1 ? null : offline()));
		const { store, rows } = memoryStore();
		const { done, slept } = runWith(cloud.translator, store, cuesOf(150));
		expect(await done).toEqual({
			cached: 0,
			translated: 50,
			fallback: 100,
			failed: 0,
			later: 100,
		});
		// Вторая пачка — попытка и 2 повтора, третью облаку не шлём.
		expect(cloud.calls).toHaveLength(4);
		expect(slept).toEqual([1000, 2000]);
		const byCue = rows.get(CLOUD_KEY)?.byCue ?? {};
		expect(Object.keys(byCue)).toHaveLength(150);
		expect(byCue["10"]?.fallback).toBeUndefined();
		expect(byCue["60"]?.fallback).toBe("network");
		expect(byCue["149"]?.fallback).toBe("network");
	});

	it("сети нет по navigator.onLine — сразу Chrome, без пауз", async () => {
		const cloud = scripted(() => offline());
		const { done, slept } = runWith(
			cloud.translator,
			memoryStore().store,
			cuesOf(3),
			{
				online: () => false,
			},
		);
		expect(await done).toMatchObject({ fallback: 3 });
		expect(cloud.calls).toHaveLength(1);
		expect(slept).toEqual([]);
	});

	it("подготовка не удалась из-за сети — пачки облаку не ждут", async () => {
		let prepares = 0;
		const cloud = scripted(() => offline());
		cloud.translator.prepare = async () => {
			prepares++;
			throw offline();
		};
		const { done, slept } = runWith(
			cloud.translator,
			memoryStore().store,
			cuesOf(3),
		);
		expect(await done).toMatchObject({ fallback: 3, later: 3 });
		// Подготовка — попытка и 2 повтора; пачку облаку не шлём — сразу Chrome.
		expect(prepares).toBe(3);
		expect(slept).toEqual([1000, 2000]);
		expect(cloud.calls).toHaveLength(0);
	});

	it("пакета Chrome нет — строки остаются без перевода и в кэш не ложатся", async () => {
		const cloud = scripted(() => offline());
		const { store, rows } = memoryStore();
		const { done } = runWith(cloud.translator, store, cuesOf(3), {
			fallback: null,
		});
		expect(await done).toEqual({
			cached: 0,
			translated: 0,
			fallback: 0,
			failed: 3,
			later: 3,
		});
		expect(rows.size).toBe(0);
	});

	it("Chrome тоже упал — строки без перевода, перевод облака сохранён", async () => {
		const cloud = scripted((batch) => ({
			items: [{ id: "0", ru: "claude line 0" }],
			failed: batch.slice(1).map((c) => ({ id: c.id, reason: "refusal" })),
		}));
		const broken = fakeTranslator(() => true).translator;
		const { store, rows } = memoryStore();
		const { done } = runWith(cloud.translator, store, cuesOf(3), {
			fallback: broken,
		});
		expect(await done).toEqual({
			cached: 0,
			translated: 1,
			fallback: 0,
			failed: 2,
		});
		expect(Object.keys(rows.get(CLOUD_KEY)?.byCue ?? {})).toEqual(["0"]);
	});

	it("401 — запасным не прячем: Chrome не зовём, ошибка уходит вкладке", async () => {
		const cloud = scripted(() => providerError("401", { status: 401 }));
		const { done, errors } = runWith(
			cloud.translator,
			memoryStore().store,
			cuesOf(3),
		);
		expect(await done).toMatchObject({ fallback: 0, failed: 3 });
		expect(chrome.calls).toHaveLength(0);
		expect(errors).toHaveLength(1);
		expect(cloud.calls).toHaveLength(1);
	});

	it("повторное открытие переводит заново только «лимит/сеть»; пометки затираются", async () => {
		const { store, rows } = memoryStore();
		await store.putTranslated(
			{ ...headOf(TRACK, CLOUD_INFO) },
			{
				"0": { ru: "claude line 0", idioms: [] },
				"1": { ru: "ru line 1", idioms: [], fallback: "limit" },
				"2": { ru: "ru line 2", idioms: [], fallback: "network" },
				"3": { ru: "ru line 3", idioms: [], fallback: "refusal" },
				"4": { ru: "ru line 4", idioms: [], fallback: "invalid" },
			},
			{ range: ["0", "4"], status: "done" },
		);
		const cloud = scripted(() => null);
		const { done, seen } = runWith(cloud.translator, store, cuesOf(5));
		expect(await done).toEqual({
			cached: 5,
			translated: 2,
			fallback: 0,
			failed: 0,
		});
		expect(cloud.calls).toEqual([["1", "2"]]);
		expect(chrome.calls).toHaveLength(0);
		expect(console.info).toHaveBeenCalledWith(
			`[Words EX] перевод ${TRACK}: запасных строк 2 — переводим заново`,
		);
		// Сначала на экране запасной из кэша, потом — перевод облака.
		expect(seen[0]?.["1"]?.fallback).toBe("limit");
		expect(seen[1]?.["1"]).toEqual({ ru: "claude line 1", idioms: [] });
		const byCue = rows.get(CLOUD_KEY)?.byCue ?? {};
		expect(byCue["1"]?.fallback).toBeUndefined();
		expect(byCue["2"]?.fallback).toBeUndefined();
		expect(byCue["3"]?.fallback).toBe("refusal");
		expect(byCue["4"]?.fallback).toBe("invalid");
	});

	it("всё переведено облаком — повторное открытие без запросов", async () => {
		const { store } = memoryStore();
		await runWith(scripted(() => null).translator, store, cuesOf(3)).done;
		const again = scripted(() => null);
		expect(
			await runWith(again.translator, store, cuesOf(3)).done,
		).toMatchObject({
			cached: 3,
			translated: 0,
		});
		expect(again.calls).toHaveLength(0);
	});
});

/** Пауза, которая не кончается. */
const never = () => new Promise<void>(() => {});

describe("createTranslation: прогресс серии", () => {
	it("доля переведённых фраз; нет дорожки — null", async () => {
		const t = createTranslation({
			pack: fakePack("available").pack,
			store: memoryStore().store,
		});
		expect(t.progress.value).toBeNull();
		t.setTrack({ trackKey: TRACK, cues: cuesOf(4) });
		await vi.waitFor(() => expect(t.progress.value).toBe(1));
		t.setTrack(null);
		expect(t.progress.value).toBeNull();
	});
});

describe("createTranslation: облако занято — Chrome сейчас, облако потом", () => {
	const overloaded = () => providerError("high demand", { status: 503 });

	it("503 — сразу Chrome; новый проход через 15 с переводит облаком и заменяет строки", async () => {
		let busy = true;
		const calls: string[][] = [];
		const translator: Translator = {
			info: {
				provider: "gemini",
				model: "g",
				promptVersion: 1,
				kind: "cloud",
				name: "Gemini",
			},
			translateBatch: async (cues) => {
				calls.push(cues.map((c) => c.id));
				if (busy) throw overloaded();
				return {
					items: cues.map((c) => ({ id: c.id, ru: `gemini ${c.text}` })),
				};
			},
		};
		const waits: number[] = [];
		let wake = () => {};
		const t = createTranslation({
			pack: fakePack("available").pack,
			store: memoryStore().store,
			choice: signal<TranslatorChoice>({ kind: "cloud", translator }),
			retry: {
				sleep: (ms) =>
					new Promise<void>((resolve) => {
						waits.push(ms);
						wake = resolve;
					}),
			},
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(60) });
		await vi.waitFor(() => expect(t.translations.value.size).toBe(60));
		// Повторов 503 нет: одна попытка, вторая пачка — сразу Chrome.
		expect(calls).toHaveLength(1);
		expect(t.translations.value.get("55")?.fallback).toBe("network");
		await vi.waitFor(() => expect(waits).toEqual([15_000]));
		// Облако всё ещё занято — следующий проход шлёт один запрос и ждёт 30 с.
		wake();
		await vi.waitFor(() => expect(waits).toEqual([15_000, 30_000]));
		expect(calls).toHaveLength(2);
		busy = false;
		wake();
		await vi.waitFor(() =>
			expect(t.translations.value.get("55")).toEqual({
				ru: "gemini line 55",
				idioms: [],
			}),
		);
		expect(t.translations.value.get("0")?.ru).toBe("gemini line 0");
		await flush();
		// Всё перевело облако — новых проходов нет.
		expect(waits).toEqual([15_000, 30_000]);
	});

	it("сменилось видео — повторы старой дорожки прекращаются", async () => {
		const calls: string[][] = [];
		const translator: Translator = {
			info: { provider: "gemini", model: "g", promptVersion: 1, kind: "cloud" },
			translateBatch: async (cues) => {
				calls.push(cues.map((c) => c.id));
				throw overloaded();
			},
		};
		const t = createTranslation({
			pack: fakePack("available").pack,
			store: memoryStore().store,
			choice: signal<TranslatorChoice>({ kind: "cloud", translator }),
			// Настоящая пауза с отменой, но мгновенная.
			retry: {
				sleep: (_, abort) =>
					new Promise<void>((resolve, reject) => {
						if (abort?.aborted) reject(abort.reason);
						abort?.addEventListener("abort", () => reject(abort.reason));
						setTimeout(resolve, 0);
					}),
			},
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await vi.waitFor(() => expect(t.translations.value.size).toBe(3));
		t.setTrack(null);
		const seen = calls.length;
		await new Promise((r) => setTimeout(r, 20));
		expect(calls).toHaveLength(seen);
	});
});

describe("createTranslation: запасной Chrome при облачном", () => {
	it("переводит Claude, пакет не скачан — клик качает пакет, меню показывает Claude", async () => {
		const p = fakePack("downloadable");
		const cloud = cloudTranslator();
		const t = createTranslation({
			pack: p.pack,
			store: memoryStore().store,
			choice: signal<TranslatorChoice>({
				kind: "cloud",
				translator: cloud.translator,
			}),
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await flush();
		t.gesture();
		expect(p.pack.install).toHaveBeenCalledTimes(1);
		p.progress(0.5);
		expect(t.status.value).toEqual({ kind: "ready", by: "Claude" });
		p.finish();
		await flush();
		expect(t.status.value).toEqual({ kind: "ready", by: "Claude" });
		// Пакет — только запасной: Claude уже перевёл, Chrome не зовём.
		expect(p.calls).toHaveLength(0);
	});

	it("пакет докачали посреди перевода — следующая неудачная пачка уходит в него", async () => {
		const p = fakePack("downloadable");
		let n = 0;
		const translator: Translator = {
			info: { provider: "cloud", model: "c", promptVersion: 1, kind: "cloud" },
			translateBatch: async () => {
				n++;
				if (n === 1) {
					// Пока идёт первая пачка, пользователь кликает — пакет качается.
					t.gesture();
					p.finish();
					await flush();
				}
				throw providerError("Connection error.", { network: true });
			},
		};
		const t = createTranslation({
			pack: p.pack,
			store: memoryStore().store,
			choice: signal<TranslatorChoice>({ kind: "cloud", translator }),
			retry: { sleep: async () => {} },
		});
		t.setTrack({ trackKey: TRACK, cues: cuesOf(3) });
		await vi.waitFor(() => expect(t.translations.value.size).toBe(3));
		expect(t.translations.value.get("0")?.fallback).toBe("network");
	});
});
