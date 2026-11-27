import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createOpenAiTranslator,
	customInfo,
	extractJson,
	forgetCompat,
	keyAccount,
	listModels,
	normalizeBase,
	originPattern,
	serviceName,
} from "../../src/adapters/translators/openai";
import type { Cue } from "../../src/core/cues";

// Custom API (27i): адрес, разбор ответа, подстройка под сервер, поток и токены. Общий контракт
// облачных адаптеров — в cloud-contract.test.ts.

const BASE = "https://llm.example.test/v1";
const INFO = customInfo(BASE, "test-model");

const cues: Cue[] = [
	{ id: "0", startMs: 0, endMs: 900, text: "Hang in there" },
];
const BATCH = JSON.stringify({
	items: [{ id: "0", ru: "Держись", idioms: [] }],
});

type Body = Record<string, unknown> & {
	messages: { role: string; content: string }[];
};

/** Поддельный `fetch`: тела запросов и заголовки; ответы — по очереди из `replies`. */
function fakeFetch(replies: (() => Response)[]) {
	const bodies: Body[] = [];
	const headers: Record<string, string>[] = [];
	let n = 0;
	const fn = vi.fn(async (_url: string, init?: RequestInit) => {
		bodies.push(JSON.parse(String(init?.body)) as Body);
		headers.push((init?.headers ?? {}) as Record<string, string>);
		const reply = replies[Math.min(n++, replies.length - 1)];
		if (!reply) throw new Error("нет ответа");
		return reply();
	}) as unknown as typeof fetch;
	return { fn, bodies, headers };
}

const ok =
	(content: string, finish = "stop", usage?: unknown) =>
	() =>
		Response.json({
			choices: [
				{ message: { role: "assistant", content }, finish_reason: finish },
			],
			usage: usage ?? { prompt_tokens: 10, completion_tokens: 5 },
		});

const bad = (status: number, message: string) => () =>
	Response.json({ error: { message } }, { status });

const make = (fetchFn: typeof fetch, key = "sk-test", onUsage = vi.fn()) =>
	createOpenAiTranslator({ base: BASE, key, fetch: fetchFn }, INFO, onUsage);

beforeEach(() => {
	forgetCompat();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("адрес", () => {
	it("normalizeBase: без хвостов, https или этот Mac", () => {
		expect(normalizeBase("https://api.openai.com/v1/")).toBe(
			"https://api.openai.com/v1",
		);
		expect(normalizeBase(" https://api.openai.com/v1/chat/completions ")).toBe(
			"https://api.openai.com/v1",
		);
		expect(normalizeBase("http://localhost:11434/v1")).toBe(
			"http://localhost:11434/v1",
		);
		expect(normalizeBase("http://example.com/v1")).toBeNull();
		expect(normalizeBase("ftp://example.com")).toBeNull();
		expect(normalizeBase("мусор")).toBeNull();
	});

	it("имя ключа, право на адрес и имя сервиса — как в Words", () => {
		const groq = "https://api.groq.com/openai/v1";
		expect(keyAccount("openai", groq)).toBe("openai@api.groq.com");
		expect(originPattern(groq)).toBe("https://api.groq.com/*");
		expect(serviceName(groq)).toBe("Groq");
		expect(serviceName(BASE)).toBe("llm.example.test");
		expect(INFO).toMatchObject({
			provider: "custom",
			model: "test-model",
			endpoint: BASE,
			vendor: "llm.example.test",
			kind: "cloud",
		});
		expect(INFO.price).toBeUndefined();
	});
});

describe("extractJson", () => {
	it("обёртка ```json, мысли <think>, текст вокруг скобок", () => {
		expect(extractJson('```json\n{"a":1}\n```')).toBe('{"a":1}');
		expect(extractJson('<think>{"x": "нет"}</think>\n{"a":1}')).toBe('{"a":1}');
		expect(extractJson('Вот ответ: {"a":{"b":2}} — готово')).toBe(
			'{"a":{"b":2}}',
		);
		expect(extractJson("  без скобок ")).toBe("без скобок");
	});
});

describe("запрос", () => {
	it("модель, system первым, подготовка в начале user, схема и предел ответа", async () => {
		const { fn, bodies, headers } = fakeFetch([ok(BATCH)]);
		await make(fn).translateBatch(cues, undefined, {
			before: [],
			after: [],
			prep: { glossary: [], characters: [], synopsis: "Синопсис серии." },
		});
		const body = bodies[0];
		expect(body?.model).toBe("test-model");
		expect(body?.messages[0]?.role).toBe("system");
		expect(body?.messages[1]?.content).toMatch(
			/^[\s\S]*Синопсис серии\.[\s\S]*Translate:/,
		);
		expect(body?.max_tokens).toBe(16000);
		expect(body?.response_format).toMatchObject({
			type: "json_schema",
			json_schema: { name: "answer", strict: false },
		});
		expect(headers[0]?.authorization).toBe("Bearer sk-test");
	});

	it("без ключа — без заголовка authorization", async () => {
		const { fn, headers } = fakeFetch([ok(BATCH)]);
		await make(fn, "").translateBatch(cues);
		expect(headers[0]).not.toHaveProperty("authorization");
	});

	it("ответ в обёртке ```json разбирается", async () => {
		const { fn } = fakeFetch([ok(`\`\`\`json\n${BATCH}\n\`\`\``)]);
		const { items } = await make(fn).translateBatch(cues);
		expect(items[0]?.ru).toBe("Держись");
	});
});

describe("подстройка под сервер", () => {
	it("400 про response_format — схема в system; второй раз сразу так", async () => {
		const { fn, bodies } = fakeFetch([
			bad(400, "response_format is not supported"),
			ok(BATCH),
		]);
		const translator = make(fn);
		const { items } = await translator.translateBatch(cues);
		expect(items).toHaveLength(1);
		expect(bodies).toHaveLength(2);
		expect(bodies[0]).toHaveProperty("response_format");
		expect(bodies[1]).not.toHaveProperty("response_format");
		expect(bodies[1]?.messages[0]?.content).toContain(
			"matching this JSON Schema",
		);
		await translator.translateBatch(cues);
		expect(bodies).toHaveLength(3);
		expect(bodies[2]).not.toHaveProperty("response_format");
	});

	it("400 про max_tokens — max_completion_tokens", async () => {
		const { fn, bodies } = fakeFetch([
			bad(
				400,
				"Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens'.",
			),
			ok(BATCH),
		]);
		await make(fn).translateBatch(cues);
		expect(bodies[1]).not.toHaveProperty("max_tokens");
		expect(bodies[1]?.max_completion_tokens).toBe(16000);
	});

	it("400 без узнаваемых слов — сбой с кодом, без повтора", async () => {
		const { fn, bodies } = fakeFetch([bad(400, "model not found")]);
		await expect(make(fn).translateBatch(cues)).rejects.toMatchObject({
			status: 400,
		});
		expect(bodies).toHaveLength(1);
	});
});

describe("поток и токены", () => {
	const sse = (chunks: unknown[]) => () =>
		new Response(
			`${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`,
			{ headers: { "content-type": "text/event-stream" } },
		);

	it("три куска по порядку, итог — склейка; токены из последнего чанка", async () => {
		const onUsage = vi.fn();
		const { fn, bodies } = fakeFetch([
			sse([
				{ choices: [{ delta: { content: "Раз, " } }] },
				{ choices: [{ delta: { content: "два, " } }] },
				{ choices: [{ delta: { content: "три." }, finish_reason: "stop" }] },
				{
					choices: [],
					usage: { prompt_tokens: 30, completion_tokens: 6 },
				},
			]),
		]);
		const deltas: string[] = [];
		const text = await make(fn, "sk-test", onUsage).explain?.(
			{ cue: cues[0] as Cue, before: [], after: [], videoKey: "youtube:x" },
			undefined,
			(d) => deltas.push(d),
		);
		expect(deltas).toEqual(["Раз, ", "два, ", "три."]);
		expect(text).toBe("Раз, два, три.");
		expect(bodies[0]?.stream).toBe(true);
		expect(bodies[0]?.stream_options).toEqual({ include_usage: true });
		expect(onUsage).toHaveBeenCalledWith(
			{ input: 30, output: 6, cacheRead: 0, cacheWrite: 0 },
			{ kind: "explain", videoKey: "youtube:x" },
		);
	});

	it("кэш промпта — в cacheRead, вход без него", async () => {
		const onUsage = vi.fn();
		const { fn } = fakeFetch([
			ok(BATCH, "stop", {
				prompt_tokens: 100,
				completion_tokens: 20,
				prompt_tokens_details: { cached_tokens: 60 },
			}),
		]);
		await make(fn, "sk-test", onUsage).translateBatch(cues);
		expect(onUsage).toHaveBeenCalledWith(
			{ input: 40, output: 20, cacheRead: 60, cacheWrite: 0 },
			{ kind: "batch", videoKey: undefined },
		);
	});
});

describe("остановка", () => {
	it("refusal и content_filter — отказ модели", async () => {
		const refusal = fakeFetch([
			() =>
				Response.json({
					choices: [
						{
							message: { content: null, refusal: "no" },
							finish_reason: "stop",
						},
					],
				}),
		]);
		const { failed } = await make(refusal.fn).translateBatch(cues);
		expect(failed?.[0]?.reason).toBe("refusal");
		const filter = fakeFetch([ok("", "content_filter")]);
		expect(
			(await make(filter.fn).translateBatch(cues)).failed?.[0]?.reason,
		).toBe("refusal");
	});

	it("length — невалидный ответ, не отказ", async () => {
		const { fn } = fakeFetch([ok('{"items": [', "length")]);
		const { failed } = await make(fn).translateBatch(cues);
		expect(failed?.[0]?.reason).toBe("invalid");
	});
});

describe("listModels", () => {
	const once = (reply: () => Response | Promise<Response>) =>
		(async () => reply()) as unknown as typeof fetch;

	it("ok — отсортированные id; 401, 403, сбой сети, 500", async () => {
		expect(
			await listModels(
				BASE,
				"k",
				once(() => Response.json({ data: [{ id: "b" }, { id: "a" }, {}] })),
			),
		).toEqual({ kind: "ok", models: ["a", "b"] });
		expect(
			await listModels(
				BASE,
				"k",
				once(() => new Response("", { status: 401 })),
			),
		).toEqual({ kind: "bad-key" });
		expect(
			await listModels(
				BASE,
				"k",
				once(() => new Response("", { status: 403 })),
			),
		).toEqual({ kind: "no-access" });
		expect(
			await listModels(
				BASE,
				"k",
				once(() => Promise.reject(new TypeError("Failed to fetch"))),
			),
		).toEqual({ kind: "no-answer" });
		expect(
			await listModels(
				BASE,
				"k",
				once(() => new Response("", { status: 500 })),
			),
		).toEqual({ kind: "http", status: 500 });
	});
});
