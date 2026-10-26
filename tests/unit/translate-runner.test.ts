import { signal } from "@preact/signals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Cue } from "../../src/core/cues";
import type {
	PackAvailability,
	TranslationStore,
	Translator,
	TranslatorPack,
} from "../../src/core/ports";
import {
	createTranslation,
	type TranslatorChoice,
	translateTrack,
} from "../../src/core/translate-runner";
import type {
	BatchContext,
	CueTranslation,
	Prep,
	TranslationRecord,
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
			return cues.map((c) => ({ id: c.id, ru: `ru ${c.text}` }));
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
) {
	const seen: Record<string, CueTranslation> = {};
	const done = translateTrack({
		translator,
		store,
		trackKey: TRACK,
		cues,
		signal,
		onCues: (byCue) => Object.assign(seen, byCue),
	});
	return { done, seen };
}

describe("translateTrack", () => {
	it("вся дорожка пачками по 50, каждая фраза — в onCues и в кэш", async () => {
		const { translator, calls } = fakeTranslator();
		const { store, rows } = memoryStore();
		const { done, seen } = run(translator, store, cuesOf(120));
		expect(await done).toEqual({ cached: 0, translated: 120, failed: 0 });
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
		expect(await done).toEqual({ cached: 60, translated: 0, failed: 0 });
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
		expect(await done).toEqual({ cached: 2, translated: 2, failed: 0 });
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
				return cues.map((c) => ({ id: c.id, ru: "ru" }));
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
		expect(await done).toEqual({ cached: 0, translated: 20, failed: 50 });
		expect(calls).toHaveLength(2);
		expect(rows.get(KEY)?.batches).toEqual([
			{ range: ["50", "69"], status: "done" },
		]);
	});

	it("пустой ответ и чужие id не считаются переводом", async () => {
		const translator: Translator = {
			info: INFO,
			translateBatch: async () => [
				{ id: "0", ru: "  " },
				{ id: "1", ru: "да" },
				{ id: "99", ru: "чужое" },
			],
		};
		const { store, rows } = memoryStore();
		expect(await run(translator, store, cuesOf(2)).done).toEqual({
			cached: 0,
			translated: 1,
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
			return cues.map((c) => ({
				id: c.id,
				ru: `ru ${c.text}`,
				idioms: [{ tokens: [0], expr: "line", meaning: "строка" }],
			}));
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
		install: vi.fn((onProgress: (p: number) => void) => {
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
		expect(t.status.value).toEqual({ kind: "needs-download" });
		expect(p.pack.install).not.toHaveBeenCalled();

		t.gesture();
		t.gesture();
		expect(p.pack.install).toHaveBeenCalledTimes(1);
		p.progress(0.4);
		expect(t.status.value).toEqual({ kind: "downloading", progress: 0.4 });
		expect(p.calls).toHaveLength(0);

		p.finish();
		await flush();
		expect(t.status.value).toEqual({ kind: "ready" });
		expect(p.calls).toHaveLength(1);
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
			return cues.map((c) => ({ id: c.id, ru: `claude ${c.text}` }));
		},
	};
	return { translator, calls };
}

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

	it("другая ошибка пачки ключ не винит", async () => {
		const { pack } = fakePack("available");
		const flaky = cloudTranslator(
			Object.assign(new Error("500"), { status: 500 }),
		);
		const choice = signal<TranslatorChoice>({
			kind: "cloud",
			translator: flaky.translator,
		});
		const t = createTranslation({ pack, store: memoryStore().store, choice });
		t.setTrack({ trackKey: TRACK, cues: cuesOf(60) });
		await flush();
		expect(t.status.value).toEqual({ kind: "ready", by: "Claude" });
		expect(flaky.calls).toHaveLength(2);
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
				return cues.map((c) => ({ id: c.id, ru: "ru" }));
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
				return cues.map((c) => ({ id: c.id, ru: "ru" }));
			},
		};
		const { store, rows } = memoryStore();
		expect(await run(translator, store, cuesOf(300)).done).toEqual({
			cached: 0,
			translated: 300,
			failed: 0,
		});
		expect(most).toBe(3);
		expect(rows.get(KEY)?.batches).toHaveLength(6);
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
		expect(await done).toEqual({ cached: 0, translated: 0, failed: 0 });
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
