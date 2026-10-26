import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	CLAUDE_INFO,
	createClaudeTranslator,
	type MessagesClient,
} from "../../src/adapters/translators/anthropic";
import type { Cue } from "../../src/core/cues";
import type { TranslationStore } from "../../src/core/ports";
import { translateTrack } from "../../src/core/translate-runner";
import type { Prep, TranslationRecord } from "../../src/core/translation";

const cuesOf = (n: number): Cue[] =>
	Array.from({ length: n }, (_, i) => ({
		id: String(i),
		startMs: i * 1000,
		endMs: i * 1000 + 900,
		text: `Hang in there ${i}`,
	}));

const PREP: Prep = {
	glossary: [{ en: "Joey", ru: "Джоуи" }],
	characters: [{ name: "Joey", gender: "m" }],
	synopsis: "Друзья в кафе.",
};

type Reply = string | { text: string; stop?: Anthropic.StopReason };

// Ответ SDK: текст и причина остановки, остальное модели не важно.
const message = (reply: Reply): Anthropic.Message => {
	const { text, stop = "end_turn" } =
		typeof reply === "string" ? { text: reply } : reply;
	return {
		id: "msg",
		type: "message",
		role: "assistant",
		model: CLAUDE_INFO.model,
		content: [{ type: "text", text, citations: null }],
		stop_reason: stop,
		stop_sequence: null,
		usage: { input_tokens: 10, output_tokens: 5 },
	} as unknown as Anthropic.Message;
};

// Валидный ответ на пачку — по номерам из текста запроса.
function translateAll(body: Anthropic.MessageCreateParamsNonStreaming): string {
	const content = body.messages[0]?.content;
	const text = Array.isArray(content)
		? content.map((b) => (b.type === "text" ? b.text : "")).join("\n")
		: String(content);
	const translate = text
		.split("Translate:\n")[1]
		?.split("\n\nContext after")[0];
	const ids = [...(translate ?? "").matchAll(/^#(\S+)$/gm)].map((m) => m[1]);
	return JSON.stringify({
		items: ids.map((id) => ({
			id,
			ru: `Держись ${id}`,
			idioms: [{ expr: "Hang in", meaning: "держись" }],
		})),
	});
}

/** Поддельный SDK: `answer` решает, что ответить на каждый запрос. */
function fakeClient(
	answer: (
		body: Anthropic.MessageCreateParamsNonStreaming,
		n: number,
	) => Reply = translateAll,
) {
	const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
	const signals: (AbortSignal | undefined)[] = [];
	const client: MessagesClient = {
		messages: {
			create: async (body, options) => {
				calls.push(body);
				signals.push(options?.signal);
				return message(answer(body, calls.length));
			},
		},
	};
	return { client, calls, signals };
}

const isPrep = (body: Anthropic.MessageCreateParamsNonStreaming) =>
	String(body.system).startsWith("You prepare");

const batchesIn = (calls: Anthropic.MessageCreateParamsNonStreaming[]) =>
	calls.filter((c) => !isPrep(c));

beforeEach(() => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("Claude: запрос", () => {
	it("Haiku 5.5, effort low, структурный вывод JSON Schema", async () => {
		const { client, calls } = fakeClient();
		await createClaudeTranslator(client).translateBatch(cuesOf(3));
		expect(calls[0]).toMatchObject({
			model: "claude-haiku-5-5",
			output_config: { effort: "low", format: { type: "json_schema" } },
		});
		expect(calls[0]?.output_config?.format?.schema).toMatchObject({
			required: ["items"],
		});
	});

	it("подготовка — первым блоком с cache_control, пачка — вторым", async () => {
		const { client, calls } = fakeClient();
		await createClaudeTranslator(client).translateBatch(cuesOf(3), undefined, {
			before: [],
			after: [],
			prep: PREP,
		});
		const content = calls[0]?.messages[0]
			?.content as Anthropic.TextBlockParam[];
		expect(content[0]?.cache_control).toEqual({ type: "ephemeral" });
		expect(content[0]?.text).toContain("Джоуи");
		expect(content[1]?.text).toContain("Translate:\n#0\nHang in there 0");
	});

	it("токены каждого запроса отдаются наружу — с видом запроса и серией", async () => {
		const { client } = fakeClient();
		const usage = vi.fn();
		await createClaudeTranslator(client, usage).translateBatch(
			cuesOf(1),
			undefined,
			{ before: [], after: [], videoKey: "netflix:1" },
		);
		expect(usage).toHaveBeenCalledWith(
			{ input_tokens: 10, output_tokens: 5 },
			{ kind: "batch", videoKey: "netflix:1" },
		);
	});

	it("подготовка — свой вид запроса и серия из scope", async () => {
		const { client } = fakeClient(() => JSON.stringify(PREP));
		const usage = vi.fn();
		await createClaudeTranslator(client, usage).prepare?.(
			cuesOf(2),
			undefined,
			{ videoKey: "youtube:x" },
		);
		expect(usage).toHaveBeenCalledWith(expect.anything(), {
			kind: "prepare",
			videoKey: "youtube:x",
		});
	});

	it("повтор и деление пачки — по строке usage на каждый реальный запрос", async () => {
		const { client, calls } = fakeClient((body, n) =>
			n <= 2 ? "мусор" : translateAll(body),
		);
		const usage = vi.fn();
		await createClaudeTranslator(client, usage).translateBatch(cuesOf(10));
		expect(calls).toHaveLength(4);
		expect(usage).toHaveBeenCalledTimes(4);
	});

	it("сигнал отмены уходит в SDK", async () => {
		const { client, signals } = fakeClient();
		const abort = new AbortController();
		await createClaudeTranslator(client).translateBatch(
			cuesOf(1),
			abort.signal,
		);
		expect(signals[0]).toBe(abort.signal);
	});
});

describe("Claude: ответ", () => {
	it("валидный JSON — переводы с идиомами", async () => {
		const { client } = fakeClient();
		const out = await createClaudeTranslator(client).translateBatch(cuesOf(2));
		expect(out.failed).toEqual([]);
		expect(out.items).toEqual([
			{
				id: "0",
				ru: "Держись 0",
				idioms: [{ tokens: [0, 1], expr: "Hang in", meaning: "держись" }],
			},
			{
				id: "1",
				ru: "Держись 1",
				idioms: [{ tokens: [0, 1], expr: "Hang in", meaning: "держись" }],
			},
		]);
	});

	it.each<[string, Reply]>([
		["мусор вместо JSON", "I can't do JSON today"],
		["отказ модели", { text: "", stop: "refusal" }],
		["обрыв по max_tokens", { text: '{"items":[', stop: "max_tokens" }],
	])("%s — повтор той же пачки", async (_, bad) => {
		const { client, calls } = fakeClient((body, n) =>
			n === 1 ? bad : translateAll(body),
		);
		const out = await createClaudeTranslator(client).translateBatch(cuesOf(10));
		expect(calls).toHaveLength(2);
		expect(out.items).toHaveLength(10);
	});

	it("невалидно дважды — пачка пополам", async () => {
		const { client, calls } = fakeClient((body, n) =>
			n <= 2 ? "мусор" : translateAll(body),
		);
		const out = await createClaudeTranslator(client).translateBatch(cuesOf(10));
		expect(calls).toHaveLength(4);
		expect(out.items.map((i) => i.id)).toEqual(cuesOf(10).map((c) => c.id));
	});

	it("невалидно всегда — фраз нет, но и исключения нет: фразы в failed с причиной invalid", async () => {
		const { client } = fakeClient(() => "мусор");
		const out = await createClaudeTranslator(client).translateBatch(cuesOf(10));
		expect(out.items).toEqual([]);
		expect(out.failed).toEqual(
			cuesOf(10).map((c) => ({ id: c.id, reason: "invalid" })),
		);
	});

	it("отказ всегда — причина refusal", async () => {
		const { client } = fakeClient(() => ({ text: "", stop: "refusal" }));
		const out = await createClaudeTranslator(client).translateBatch(cuesOf(3));
		expect(out.failed).toEqual(
			cuesOf(3).map((c) => ({ id: c.id, reason: "refusal" })),
		);
	});

	it("отказ на одной половине — refusal только у её фраз", async () => {
		const { client } = fakeClient((body, n) => {
			if (n <= 2) return "мусор";
			// Левая половина (с фразой 0) — отказ, правая — перевод.
			const answer = translateAll(body);
			return answer.includes('"id":"0"')
				? { text: "", stop: "refusal" }
				: answer;
		});
		const out = await createClaudeTranslator(client).translateBatch(cuesOf(10));
		expect(out.items.map((i) => i.id)).toEqual(["5", "6", "7", "8", "9"]);
		expect(out.failed).toEqual(
			["0", "1", "2", "3", "4"].map((id) => ({ id, reason: "refusal" })),
		);
	});

	// Ошибка API в SDK: код и заголовки ответа.
	const apiError = (status: number, headers: Record<string, string> = {}) =>
		Object.assign(new Error(`${status} ошибка`), {
			status,
			headers: new Headers(headers),
		});

	it("ошибка API — исключение с кодом: по нему ядро решает, повторять ли", async () => {
		const client: MessagesClient = {
			messages: { create: () => Promise.reject(apiError(401)) },
		};
		await expect(
			createClaudeTranslator(client).translateBatch(cuesOf(3)),
		).rejects.toMatchObject({ status: 401, message: "401 ошибка" });
	});

	it("429 — с паузой из Retry-After", async () => {
		const client: MessagesClient = {
			messages: {
				create: () => Promise.reject(apiError(429, { "retry-after": "7" })),
			},
		};
		await expect(
			createClaudeTranslator(client).translateBatch(cuesOf(3)),
		).rejects.toMatchObject({ status: 429, retryAfterMs: 7000 });
	});

	it("обрыв связи (ошибка без кода) — network", async () => {
		const client: MessagesClient = {
			messages: {
				create: () => Promise.reject(new Error("Connection error.")),
			},
		};
		const error = await createClaudeTranslator(client)
			.translateBatch(cuesOf(3))
			.catch((e: unknown) => e);
		expect(error).toMatchObject({ network: true });
		expect(error).not.toHaveProperty("status");
	});

	it("отмена — исключение как есть, без признаков сбоя", async () => {
		const abort = new AbortController();
		abort.abort();
		const client: MessagesClient = {
			messages: { create: () => Promise.reject(new Error("aborted")) },
		};
		const error = await createClaudeTranslator(client)
			.translateBatch(cuesOf(3), abort.signal)
			.catch((e: unknown) => e);
		expect(error).not.toHaveProperty("network");
	});
});

describe("Claude: подготовка", () => {
	it("валидная — глоссарий, персонажи, синопсис", async () => {
		const { client, calls } = fakeClient(() => JSON.stringify(PREP));
		const prep = await createClaudeTranslator(client).prepare?.(cuesOf(3));
		expect(prep).toEqual(PREP);
		expect(isPrep(calls[0] as Anthropic.MessageCreateParamsNonStreaming)).toBe(
			true,
		);
	});

	it("невалидная — исключение", async () => {
		const { client } = fakeClient(() => "{}");
		await expect(
			createClaudeTranslator(client).prepare?.(cuesOf(3)),
		).rejects.toThrow("подготовка");
	});
});

// Хранилище в памяти, как в db/library: пачки и подготовка сливаются в запись.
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

describe("Claude: дорожка целиком", () => {
	const prepOrBatch = (
		body: Anthropic.MessageCreateParamsNonStreaming,
	): Reply => (isPrep(body) ? JSON.stringify(PREP) : translateAll(body));

	const translate = (
		client: MessagesClient,
		store: TranslationStore,
		n: number,
	) =>
		translateTrack({
			translator: createClaudeTranslator(client),
			store,
			trackKey: "netflix:81946364:en.cc",
			cues: cuesOf(n),
			signal: new AbortController().signal,
			onCues: () => {},
		});

	it("подготовка + пачки, всё в кэше под ключом anthropic", async () => {
		const { client, calls } = fakeClient(prepOrBatch);
		const { store, rows } = memoryStore();
		expect(await translate(client, store, 120)).toEqual({
			cached: 0,
			translated: 120,
			fallback: 0,
			failed: 0,
		});
		expect(calls.filter(isPrep)).toHaveLength(1);
		expect(batchesIn(calls)).toHaveLength(3);
		const row = rows.get("netflix:81946364:en.cc:anthropic:claude-haiku-5-5:3");
		expect(row).toMatchObject(PREP);
		expect(row?.byCue["7"]?.idioms).toHaveLength(1);
	});

	it("повторное открытие — 0 запросов", async () => {
		const { store } = memoryStore();
		await translate(fakeClient(prepOrBatch).client, store, 120);
		const again = fakeClient(prepOrBatch);
		expect(await translate(again.client, store, 120)).toMatchObject({
			cached: 120,
			translated: 0,
		});
		expect(again.calls).toHaveLength(0);
	});
});
