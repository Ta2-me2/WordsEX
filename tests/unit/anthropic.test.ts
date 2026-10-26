import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	CLAUDE_INFO,
	claudeTokens,
	createClaudeTranslator,
	type MessagesClient,
} from "../../src/adapters/translators/anthropic";
import type { Cue } from "../../src/core/cues";
import type { Prep } from "../../src/core/translation";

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

beforeEach(() => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("Claude: своё", () => {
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

	it("запрос подготовки — один блок без кэша: он у дорожки один", async () => {
		const { client, calls } = fakeClient(() => JSON.stringify(PREP));
		await createClaudeTranslator(client).prepare?.(cuesOf(2));
		const content = calls[0]?.messages[0]
			?.content as Anthropic.TextBlockParam[];
		expect(content).toHaveLength(1);
		expect(content[0]?.cache_control).toBeUndefined();
	});

	it("токены с кэшем промпта — в формате usage", () => {
		expect(
			claudeTokens({
				input_tokens: 100,
				output_tokens: 50,
				cache_read_input_tokens: 400,
				cache_creation_input_tokens: 30,
			} as Anthropic.Usage),
		).toEqual({ input: 100, output: 50, cacheRead: 400, cacheWrite: 30 });
	});
});
