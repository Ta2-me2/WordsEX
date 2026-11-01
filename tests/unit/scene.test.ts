import { describe, expect, it, vi } from "vitest";
import type { Cue } from "../../src/core/cues";
import type { Translator } from "../../src/core/ports";
import {
	createScene,
	type ExplanationRow,
	explainKey,
	type LookupRow,
	lemmaOf,
	lookupKey,
	type SceneStore,
} from "../../src/core/scene";
import type { SceneRequest } from "../../src/core/translation";

const cue = (id: string, text: string): Cue => ({
	id,
	startMs: 0,
	endMs: 1,
	text,
});

const ran = cue("1", "He ran the show.");
const req = (term: string, at = ran): SceneRequest & { term: string } => ({
	cue: at,
	before: [cue("0", "Who was in charge?")],
	after: [cue("2", "Like a boss.")],
	term,
});

function memoryStore(): SceneStore & {
	lookups: Map<string, LookupRow>;
	explanations: Map<string, ExplanationRow>;
} {
	const lookups = new Map<string, LookupRow>();
	const explanations = new Map<string, ExplanationRow>();
	return {
		lookups,
		explanations,
		getLookup: async (key) => lookups.get(key) ?? null,
		putLookup: async (row) => void lookups.set(row.key, row),
		getExplanation: async (key) => explanations.get(key) ?? null,
		putExplanation: async (row) => void explanations.set(row.key, row),
	};
}

// LLM-переводчик, считающий запросы слоя 2.
function llm() {
	const calls = { lookup: 0, explain: 0 };
	const translator: Translator = {
		info: {
			provider: "anthropic",
			model: "claude-haiku-5-5",
			promptVersion: 3,
			kind: "cloud",
		},
		translateBatch: async () => ({ items: [] }),
		lookup: async (r) => {
			calls.lookup++;
			return { lemma: "run", meaning: `значение ${r.term}` };
		},
		explain: async (_r, _signal, onText) => {
			calls.explain++;
			onText?.("Это ");
			onText?.("про начальника.");
			return "Это про начальника.";
		},
	};
	return { translator, calls };
}

describe("значение в сцене", () => {
	it("первый раз — запрос и запись в кэш; повтор — из кэша, 0 запросов", async () => {
		const store = memoryStore();
		const { translator, calls } = llm();
		const scene = createScene({
			translator: () => translator,
			store,
			now: () => 7,
		});
		expect(await scene.meaning(req("ran"), "run")).toEqual({
			kind: "word",
			lemma: "run",
			meaning: "значение ran",
			cached: false,
		});
		expect([...store.lookups.values()]).toEqual([
			{
				key: await lookupKey("run", ran),
				lemma: "run",
				meaningInContext: "значение ran",
				model: "claude-haiku-5-5",
				createdAt: 7,
			},
		]);
		expect(await scene.meaning(req("ran"), "run")).toEqual({
			kind: "word",
			lemma: "run",
			meaning: "значение ran",
			cached: true,
		});
		expect(calls.lookup).toBe(1);
	});

	it("другая форма той же леммы в той же реплике — из кэша", async () => {
		const { translator, calls } = llm();
		const scene = createScene({
			translator: () => translator,
			store: memoryStore(),
		});
		await scene.meaning(req("ran"), "run");
		const again = await scene.meaning(req("run"), "run");
		expect(again).toMatchObject({ cached: true });
		expect(calls.lookup).toBe(1);
	});

	it("та же лемма в другой реплике — новый запрос", async () => {
		const { translator, calls } = llm();
		const scene = createScene({
			translator: () => translator,
			store: memoryStore(),
		});
		await scene.meaning(req("ran"), "run");
		await scene.meaning(req("ran", cue("5", "She ran away.")), "run");
		expect(calls.lookup).toBe(2);
	});

	it("отмена — исключение, в кэш ничего", async () => {
		const store = memoryStore();
		const abort = new AbortController();
		let started = false;
		const translator: Translator = {
			...llm().translator,
			lookup: (_r, signal) =>
				new Promise((_, reject) => {
					started = true;
					signal?.addEventListener("abort", () => reject(signal.reason));
				}),
		};
		const scene = createScene({ translator: () => translator, store });
		const pending = scene.meaning(req("ran"), "run", abort.signal);
		await vi.waitFor(() => expect(started).toBe(true));
		abort.abort();
		await expect(pending).rejects.toBeDefined();
		expect(store.lookups.size).toBe(0);
	});

	it("без ключа или у Chrome (нет `lookup`) — «нужен ключ», 0 запросов", async () => {
		const chrome: Translator = {
			info: {
				provider: "chrome",
				model: "en-ru",
				promptVersion: 1,
				kind: "local",
			},
			translateBatch: async () => ({ items: [] }),
		};
		for (const translator of [null, chrome]) {
			const scene = createScene({
				translator: () => translator,
				store: memoryStore(),
			});
			expect(await scene.meaning(req("ran"), "run")).toEqual({
				kind: "needs-key",
			});
		}
	});

	it("уже оплаченное показываем и без ключа", async () => {
		const store = memoryStore();
		await createScene({ translator: () => llm().translator, store }).meaning(
			req("ran"),
			"run",
		);
		const offline = createScene({ translator: () => null, store });
		expect(await offline.meaning(req("ran"), "run")).toMatchObject({
			kind: "word",
			cached: true,
		});
	});

	it("кэш не прочитался — запрос всё равно идёт", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { translator, calls } = llm();
		const store: SceneStore = {
			...memoryStore(),
			getLookup: () => Promise.reject(new Error("фон не ответил")),
		};
		const scene = createScene({ translator: () => translator, store });
		expect(await scene.meaning(req("ran"), "run")).toMatchObject({
			meaning: "значение ran",
		});
		expect(calls.lookup).toBe(1);
		vi.restoreAllMocks();
	});
});

describe("объяснение", () => {
	it("потоком, потом из кэша целиком одним куском, 0 запросов", async () => {
		const store = memoryStore();
		const { translator, calls } = llm();
		const scene = createScene({ translator: () => translator, store });
		const first: string[] = [];
		expect(
			await scene.explain(req("ran"), undefined, (d) => first.push(d)),
		).toEqual({
			kind: "text",
			text: "Это про начальника.",
			cached: false,
		});
		expect(first).toEqual(["Это ", "про начальника."]);
		const second: string[] = [];
		expect(
			await scene.explain(req("ran"), undefined, (d) => second.push(d)),
		).toMatchObject({
			cached: true,
		});
		expect(second).toEqual(["Это про начальника."]);
		expect(calls.explain).toBe(1);
	});

	it("другие соседи — другое объяснение", async () => {
		const { translator, calls } = llm();
		const scene = createScene({
			translator: () => translator,
			store: memoryStore(),
		});
		await scene.explain(req("ran"));
		await scene.explain({ ...req("ran"), after: [] });
		expect(calls.explain).toBe(2);
	});

	it("без ключа — «нужен ключ», 0 запросов", async () => {
		const scene = createScene({ translator: () => null, store: memoryStore() });
		expect(await scene.explain(req("ran"))).toEqual({ kind: "needs-key" });
	});
});

describe("ключи кэша", () => {
	it("стабильны; значение — по лемме и реплике, объяснение — ещё по слову клика", async () => {
		expect(await lookupKey("run", ran)).toBe(
			await lookupKey("run", { ...ran, id: "9" }),
		);
		expect(await lookupKey("run", ran)).not.toBe(await lookupKey("show", ran));
		expect(await lookupKey("run", ran)).toMatch(/^[0-9a-f]{64}$/);
		expect(await explainKey(req("ran"))).toBe(await explainKey(req("Ran")));
		expect(await explainKey(req("ran"))).not.toBe(
			await explainKey(req("show")),
		);
		expect(await explainKey(req("ran"))).not.toBe(
			await explainKey({ ...req("ran"), before: [] }),
		);
	});

	it("лемма — первая статья, нет статьи — само слово в нижнем регистре", () => {
		expect(lemmaOf("ran", [{ lemma: "run", pos: [], senses: [] }])).toBe("run");
		expect(lemmaOf("Arasaka", [])).toBe("arasaka");
	});
});
