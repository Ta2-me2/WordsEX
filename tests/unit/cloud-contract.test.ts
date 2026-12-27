import type Anthropic from "@anthropic-ai/sdk";
import {
	ApiError,
	type GenerateContentParameters,
	type GenerateContentResponse,
} from "@google/genai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	CLAUDE_INFO,
	createClaudeTranslator,
	type MessagesClient,
} from "../../src/adapters/translators/anthropic";
import {
	createGeminiTranslator,
	type GenerateClient,
	geminiInfo,
} from "../../src/adapters/translators/gemini";
import {
	createOpenAiTranslator,
	customInfo,
	forgetCompat,
} from "../../src/adapters/translators/openai";
import type { Cue } from "../../src/core/cues";
import { CHAT_SYSTEM, PRACTICE_SYSTEM } from "../../src/core/llm/prompt";
import type { OnUsage, UsageMeta } from "../../src/core/llm/translator";
import type { TranslationStore, Translator } from "../../src/core/ports";
import { translateTrack } from "../../src/core/translate-runner";
import {
	type CueTranslation,
	type Prep,
	type TranslationRecord,
	type TranslatorInfo,
	translationKey,
} from "../../src/core/translation";

// Общий контракт облачных адаптеров (F14, этап 10): одни и те же случаи на поддельных SDK
// Claude и Gemini. Своё у каждого (параметры запроса, кэш промпта) — в его тестах.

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

/** Ответ модели: текст с нормальной остановкой, отказ или обрыв по длине. */
type Reply = string | { refusal: true } | { truncated: string };

/** Что ушло в API, без обёрток SDK. */
interface Sent {
	system: string;
	text: string;
	signal?: AbortSignal;
	/** Запрос шёл потоком. */
	stream?: true;
}

// Поток поддельных SDK: ответ приходит двумя кусками.
const pieces = (text: string) => {
	const half = Math.ceil(text.length / 2);
	return [text.slice(0, half), text.slice(half)].filter(Boolean);
};

/** Сбой запроса: HTTP-код (у 429 — пауза в секундах) или обрыв связи. */
type Failure = { status: number; retrySeconds?: number } | "network" | "abort";

interface Stand {
	name: string;
	info: TranslatorInfo;
	/** Переводчик на поддельном SDK; `answer` решает, что ответить на каждый запрос. */
	make(
		answer: (sent: Sent, n: number) => Reply,
		onUsage?: OnUsage,
	): { translator: Translator; sent: Sent[] };
	/** Переводчик, у которого каждый запрос падает так. */
	failing(failure: Failure): Translator;
}

// У обоих поддельных SDK на каждый ответ — 10 токенов входа и 5 выхода.
const TOKENS = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 };

const claude: Stand = {
	name: "Claude",
	info: CLAUDE_INFO,
	make(answer, onUsage) {
		const sent: Sent[] = [];
		const respond = (
			body: Anthropic.MessageCreateParamsNonStreaming,
			options?: { signal?: AbortSignal },
			stream?: true,
		) => {
			const content = body.messages[0]?.content;
			const text = Array.isArray(content)
				? content.map((b) => (b.type === "text" ? b.text : "")).join("\n")
				: String(content);
			const s: Sent = {
				system: String(body.system),
				text,
				signal: options?.signal,
				...(stream && { stream }),
			};
			sent.push(s);
			const reply = answer(s, sent.length);
			const [out, stop] =
				typeof reply === "string"
					? [reply, "end_turn"]
					: "refusal" in reply
						? ["", "refusal"]
						: [reply.truncated, "max_tokens"];
			return {
				id: "msg",
				type: "message",
				role: "assistant",
				model: CLAUDE_INFO.model,
				content: [{ type: "text", text: out, citations: null }],
				stop_reason: stop,
				stop_sequence: null,
				usage: { input_tokens: 10, output_tokens: 5 },
			} as unknown as Anthropic.Message;
		};
		const client: MessagesClient = {
			messages: {
				create: async (body, options) => respond(body, options),
				stream: (body, options) => {
					const listeners: ((delta: string) => void)[] = [];
					return {
						on: (_event, listener) => listeners.push(listener),
						finalMessage: async () => {
							const message = respond(body, options, true);
							const block = message.content[0];
							for (const piece of pieces(
								block?.type === "text" ? block.text : "",
							))
								for (const listener of listeners) listener(piece);
							return message;
						},
					};
				},
			},
		};
		return { translator: createClaudeTranslator(client, onUsage), sent };
	},
	failing(failure) {
		const error =
			failure === "network"
				? new Error("Connection error.")
				: failure === "abort"
					? new Error("aborted")
					: Object.assign(new Error(`${failure.status} ошибка`), {
							status: failure.status,
							headers: new Headers(
								failure.retrySeconds !== undefined
									? { "retry-after": String(failure.retrySeconds) }
									: {},
							),
						});
		return createClaudeTranslator({
			messages: { create: () => Promise.reject(error) },
		});
	},
};

const gemini: Stand = {
	name: "Gemini",
	info: geminiInfo(),
	make(answer, onUsage) {
		const sent: Sent[] = [];
		const respond = (params: GenerateContentParameters, stream?: true) => {
			const contents = params.contents as {
				parts: { text: string }[];
			}[];
			const s: Sent = {
				system: String(params.config?.systemInstruction),
				text: (contents[0]?.parts ?? []).map((p) => p.text).join("\n"),
				signal: params.config?.abortSignal,
				...(stream && { stream }),
			};
			sent.push(s);
			const reply = answer(s, sent.length);
			const [out, finishReason] =
				typeof reply === "string"
					? [reply, "STOP"]
					: "refusal" in reply
						? ["", "SAFETY"]
						: [reply.truncated, "MAX_TOKENS"];
			return {
				candidates: [
					{
						content: { role: "model", parts: [{ text: out }] },
						finishReason,
					},
				],
				usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
			} as unknown as GenerateContentResponse;
		};
		const client: GenerateClient = {
			models: {
				generateContent: async (params) => respond(params),
				// Как у Google: куски текста, причина остановки и токены — в последнем.
				generateContentStream: async (params) => {
					const whole = respond(params, true);
					const candidate = whole.candidates?.[0];
					const text = candidate?.content?.parts?.[0]?.text ?? "";
					const parts = pieces(text);
					return (async function* () {
						for (const [i, piece] of parts.entries()) {
							const last = i === parts.length - 1;
							yield {
								candidates: [
									{
										content: { role: "model", parts: [{ text: piece }] },
										...(last && { finishReason: candidate?.finishReason }),
									},
								],
								...(last && { usageMetadata: whole.usageMetadata }),
							} as unknown as GenerateContentResponse;
						}
						if (!parts.length) yield whole;
					})();
				},
			},
		};
		return {
			translator: createGeminiTranslator(client, geminiInfo(), onUsage),
			sent,
		};
	},
	failing(failure) {
		const error =
			failure === "network"
				? new TypeError("Failed to fetch")
				: failure === "abort"
					? new Error("aborted")
					: new ApiError({
							status: failure.status,
							// Как SDK: тело ответа JSON-строкой в `message`.
							message: JSON.stringify({
								error: {
									code: failure.status,
									message: "ошибка",
									details:
										failure.retrySeconds !== undefined
											? [
													{
														"@type": "type.googleapis.com/google.rpc.RetryInfo",
														retryDelay: `${failure.retrySeconds}s`,
													},
												]
											: [],
								},
							}),
						});
		return createGeminiTranslator({
			models: { generateContent: () => Promise.reject(error) },
		});
	},
};

const CUSTOM_BASE = "https://llm.example.test/v1";
const CUSTOM_INFO = customInfo(CUSTOM_BASE, "test-model");

/** Ответ OpenAI-сервера потоком: куски, итог с причиной и токенами, `[DONE]`. */
const openAiSse = (parts: string[], finish: string) =>
	[
		...parts.map((content) => ({ choices: [{ delta: { content } }] })),
		{
			choices: [{ delta: {}, finish_reason: finish }],
			usage: { prompt_tokens: 10, completion_tokens: 5 },
		},
	]
		.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
		.join("")
		.concat("data: [DONE]\n\n");

// Custom API (27i): поддельный `fetch` вместо SDK.
const custom: Stand = {
	name: "Custom API",
	info: CUSTOM_INFO,
	make(answer, onUsage) {
		const sent: Sent[] = [];
		const fetchFn = (async (_url: string, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body)) as {
				messages: { content: string }[];
				stream?: boolean;
			};
			const s: Sent = {
				system: body.messages[0]?.content ?? "",
				text: body.messages[1]?.content ?? "",
				signal: init?.signal ?? undefined,
				...(body.stream && { stream: true as const }),
			};
			sent.push(s);
			const reply = answer(s, sent.length);
			const [out, finish] =
				typeof reply === "string"
					? [reply, "stop"]
					: "refusal" in reply
						? ["", "content_filter"]
						: [reply.truncated, "length"];
			if (body.stream)
				return new Response(openAiSse(pieces(out), finish), {
					headers: { "content-type": "text/event-stream" },
				});
			return Response.json({
				choices: [
					{
						message: { role: "assistant", content: out },
						finish_reason: finish,
					},
				],
				usage: { prompt_tokens: 10, completion_tokens: 5 },
			});
		}) as typeof fetch;
		return {
			translator: createOpenAiTranslator(
				{ base: CUSTOM_BASE, key: "sk-test", fetch: fetchFn },
				CUSTOM_INFO,
				onUsage,
			),
			sent,
		};
	},
	failing(failure) {
		const fetchFn = (async () => {
			if (failure === "network") throw new TypeError("Failed to fetch");
			if (failure === "abort") throw new Error("aborted");
			return Response.json(
				{ error: { message: "ошибка" } },
				{
					status: failure.status,
					headers:
						failure.retrySeconds !== undefined
							? { "retry-after": String(failure.retrySeconds) }
							: {},
				},
			);
		}) as typeof fetch;
		return createOpenAiTranslator(
			{ base: CUSTOM_BASE, key: "sk-test", fetch: fetchFn },
			CUSTOM_INFO,
		);
	},
};

const isPrep = (sent: Sent) => sent.system.startsWith("You prepare");

// Валидный ответ на пачку — по номерам из текста запроса.
function translateAll(sent: Sent): string {
	const translate = sent.text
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

const prepOrBatch = (sent: Sent): Reply =>
	isPrep(sent) ? JSON.stringify(PREP) : translateAll(sent);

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

const TRACK = "netflix:81946364:en.cc";

const translate = (
	translator: Translator,
	store: TranslationStore,
	n: number,
) =>
	translateTrack({
		translator,
		store,
		trackKey: TRACK,
		cues: cuesOf(n),
		signal: new AbortController().signal,
		onCues: () => {},
	});

beforeEach(() => {
	forgetCompat();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe.each([claude, gemini, custom])(
	"$name: контракт облачного адаптера",
	(stand) => {
		describe("ответ", () => {
			it("валидный JSON — переводы с идиомами, номера слов найдены", async () => {
				const { translator } = stand.make(translateAll);
				const out = await translator.translateBatch(cuesOf(2));
				expect(out.failed).toEqual([]);
				expect(out.items).toEqual(
					["0", "1"].map((id) => ({
						id,
						ru: `Держись ${id}`,
						idioms: [{ tokens: [0, 1], expr: "Hang in", meaning: "держись" }],
					})),
				);
			});

			it.each<[string, Reply]>([
				["мусор вместо JSON", "I can't do JSON today"],
				["обрыв по длине", { truncated: '{"items":[' }],
			])("%s один раз — повтор той же пачки", async (_, bad) => {
				const { translator, sent } = stand.make((s, n) =>
					n === 1 ? bad : translateAll(s),
				);
				const out = await translator.translateBatch(cuesOf(10));
				expect(sent).toHaveLength(2);
				expect(out.items).toHaveLength(10);
			});

			it("отказ модели — без повтора, сразу пополам", async () => {
				const { translator, sent } = stand.make((s, n) =>
					n === 1 ? { refusal: true } : translateAll(s),
				);
				const out = await translator.translateBatch(cuesOf(10));
				expect(sent).toHaveLength(3);
				expect(out.items.map((i) => i.id)).toEqual(cuesOf(10).map((c) => c.id));
			});

			it("невалидно дважды — пачка пополам, все фразы переведены", async () => {
				const { translator, sent } = stand.make((s, n) =>
					n <= 2 ? "мусор" : translateAll(s),
				);
				const out = await translator.translateBatch(cuesOf(10));
				expect(sent).toHaveLength(4);
				expect(out.items.map((i) => i.id)).toEqual(cuesOf(10).map((c) => c.id));
			});

			it("невалидно всегда — фразы в failed с причиной invalid, без исключения", async () => {
				const { translator } = stand.make(() => "мусор");
				const out = await translator.translateBatch(cuesOf(10));
				expect(out.items).toEqual([]);
				expect(out.failed).toEqual(
					cuesOf(10).map((c) => ({ id: c.id, reason: "invalid" })),
				);
			});

			it("отказ всегда — причина refusal", async () => {
				const { translator } = stand.make(() => ({ refusal: true }));
				const out = await translator.translateBatch(cuesOf(3));
				expect(out.failed).toEqual(
					cuesOf(3).map((c) => ({ id: c.id, reason: "refusal" })),
				);
			});

			it("отказ на одной половине — refusal только у её фраз", async () => {
				const { translator } = stand.make((s, n) => {
					if (n <= 2) return "мусор";
					// Левая половина (с фразой 0) — отказ, правая — перевод.
					const answer = translateAll(s);
					return answer.includes('"id":"0"') ? { refusal: true } : answer;
				});
				const out = await translator.translateBatch(cuesOf(10));
				expect(out.items.map((i) => i.id)).toEqual(["5", "6", "7", "8", "9"]);
				expect(out.failed).toEqual(
					["0", "1", "2", "3", "4"].map((id) => ({ id, reason: "refusal" })),
				);
			});
		});

		describe("сбой запроса", () => {
			it("401 — исключение с кодом: по нему ядро видит, что ключ не подошёл", async () => {
				await expect(
					stand.failing({ status: 401 }).translateBatch(cuesOf(3)),
				).rejects.toMatchObject({ status: 401 });
			});

			it("429 — с паузой из ответа API", async () => {
				await expect(
					stand
						.failing({ status: 429, retrySeconds: 7 })
						.translateBatch(cuesOf(3)),
				).rejects.toMatchObject({ status: 429, retryAfterMs: 7000 });
			});

			it("429 без паузы — код без retryAfterMs: ядро ждёт по степени двойки", async () => {
				const error = await stand
					.failing({ status: 429 })
					.translateBatch(cuesOf(3))
					.catch((e: unknown) => e);
				expect(error).toMatchObject({ status: 429 });
				expect(
					(error as { retryAfterMs?: number }).retryAfterMs,
				).toBeUndefined();
			});

			it("обрыв связи (ошибка без кода) — network", async () => {
				const error = await stand
					.failing("network")
					.translateBatch(cuesOf(3))
					.catch((e: unknown) => e);
				expect(error).toMatchObject({ network: true });
				expect(error).not.toHaveProperty("status");
			});

			it("отмена — исключение как есть, без признаков сбоя", async () => {
				const abort = new AbortController();
				abort.abort();
				const error = await stand
					.failing("abort")
					.translateBatch(cuesOf(3), abort.signal)
					.catch((e: unknown) => e);
				expect(error).not.toHaveProperty("network");
				expect(error).not.toHaveProperty("status");
			});

			it("сигнал отмены уходит в API: отмена вкладки обрывает запрос", async () => {
				const { translator, sent } = stand.make(translateAll);
				const abort = new AbortController();
				await translator.translateBatch(cuesOf(1), abort.signal);
				expect(sent[0]?.signal?.aborted).toBe(false);
				abort.abort();
				expect(sent[0]?.signal?.aborted).toBe(true);
			});
		});

		describe("подготовка", () => {
			it("валидная — глоссарий, персонажи, синопсис", async () => {
				const { translator, sent } = stand.make(() => JSON.stringify(PREP));
				expect(await translator.prepare?.(cuesOf(3))).toEqual(PREP);
				expect(sent[0] && isPrep(sent[0])).toBe(true);
			});

			it("невалидная — исключение", async () => {
				const { translator } = stand.make(() => "{}");
				await expect(translator.prepare?.(cuesOf(3))).rejects.toThrow(
					"подготовка",
				);
			});

			it("подготовка уходит в каждую пачку", async () => {
				const { translator, sent } = stand.make(translateAll);
				await translator.translateBatch(cuesOf(3), undefined, {
					before: [],
					after: [],
					prep: PREP,
				});
				expect(sent[0]?.text).toContain("Джоуи");
				expect(sent[0]?.text).toContain("Translate:\n#0\nHang in there 0");
			});
		});

		describe("usage", () => {
			it("токены пачки — с видом запроса и серией", async () => {
				const usage = vi.fn();
				const { translator } = stand.make(translateAll, usage);
				await translator.translateBatch(cuesOf(1), undefined, {
					before: [],
					after: [],
					videoKey: "netflix:1",
				});
				expect(usage).toHaveBeenCalledWith(TOKENS, {
					kind: "batch",
					videoKey: "netflix:1",
				});
			});

			it("подготовка — свой вид запроса и серия из scope", async () => {
				const usage = vi.fn();
				const { translator } = stand.make(() => JSON.stringify(PREP), usage);
				await translator.prepare?.(cuesOf(2), undefined, {
					videoKey: "youtube:x",
				});
				expect(usage).toHaveBeenCalledWith(TOKENS, {
					kind: "prepare",
					videoKey: "youtube:x",
				});
			});

			it("повтор и деление пачки — по строке на каждый реальный запрос", async () => {
				const usage = vi.fn();
				const { translator, sent } = stand.make(
					(s, n) => (n <= 2 ? "мусор" : translateAll(s)),
					usage,
				);
				await translator.translateBatch(cuesOf(10));
				expect(sent).toHaveLength(4);
				expect(usage).toHaveBeenCalledTimes(4);
			});
		});

		describe("дорожка целиком", () => {
			it("подготовка + пачки, всё в кэше под ключом провайдера и модели", async () => {
				const { translator, sent } = stand.make(prepOrBatch);
				const { store, rows } = memoryStore();
				expect(await translate(translator, store, 120)).toEqual({
					cached: 0,
					translated: 120,
					fallback: 0,
					failed: 0,
				});
				expect(sent.filter(isPrep)).toHaveLength(1);
				expect(sent.filter((s) => !isPrep(s))).toHaveLength(3);
				const key = translationKey(TRACK, stand.info);
				expect(key).toContain(`:${stand.info.provider}:${stand.info.model}`);
				const row = rows.get(key);
				expect(row).toMatchObject(PREP);
				expect(row?.byCue["7"]?.idioms).toHaveLength(1);
			});

			it("повторное открытие — 0 запросов", async () => {
				const { store } = memoryStore();
				await translate(stand.make(prepOrBatch).translator, store, 120);
				const again = stand.make(prepOrBatch);
				expect(await translate(again.translator, store, 120)).toMatchObject({
					cached: 120,
					translated: 0,
				});
				expect(again.sent).toHaveLength(0);
			});
		});
	},
);

describe("кэш у каждого провайдера свой", () => {
	it("Claude, потом Gemini — две записи; снова Claude — 0 запросов", async () => {
		const { store, rows } = memoryStore();
		const first = claude.make(prepOrBatch);
		await translate(first.translator, store, 60);
		const second = gemini.make(prepOrBatch);
		expect(await translate(second.translator, store, 60)).toMatchObject({
			cached: 0,
			translated: 60,
		});
		expect(second.sent.length).toBeGreaterThan(0);
		expect([...rows.keys()].sort()).toEqual(
			[
				translationKey(TRACK, CLAUDE_INFO),
				translationKey(TRACK, geminiInfo()),
			].sort(),
		);
		const third = claude.make(prepOrBatch);
		expect(await translate(third.translator, store, 60)).toMatchObject({
			cached: 60,
			translated: 0,
		});
		expect(third.sent).toHaveLength(0);
	});

	it("Gemini → Custom API → снова Gemini — две записи, третий проход — 0 запросов", async () => {
		const { store, rows } = memoryStore();
		await translate(gemini.make(prepOrBatch).translator, store, 60);
		const second = custom.make(prepOrBatch);
		expect(await translate(second.translator, store, 60)).toMatchObject({
			cached: 0,
			translated: 60,
		});
		expect([...rows.keys()].sort()).toEqual(
			[
				translationKey(TRACK, geminiInfo()),
				translationKey(TRACK, CUSTOM_INFO),
			].sort(),
		);
		const third = gemini.make(prepOrBatch);
		expect(await translate(third.translator, store, 60)).toMatchObject({
			cached: 60,
			translated: 0,
		});
		expect(third.sent).toHaveLength(0);
	});

	it("Custom API: у одной модели на разных серверах кэш свой; ключ без протокола", () => {
		const a = translationKey(TRACK, customInfo("https://a.test/v1", "m"));
		const b = translationKey(TRACK, customInfo("https://b.test/v1", "m"));
		expect(a).not.toBe(b);
		expect(a).toBe(`${TRACK}:custom:m@a.test/v1:1`);
	});

	it("у моделей Gemini кэш свой, у тарифов одной модели — общий", () => {
		const fast = translationKey(TRACK, geminiInfo("gemini-3.5-flash-lite"));
		expect(translationKey(TRACK, geminiInfo("gemini-2.5-flash-lite"))).not.toBe(
			fast,
		);
		expect(
			translationKey(TRACK, geminiInfo("gemini-3.5-flash-lite", true)),
		).toBe(fast);
	});
});

// Автосубтитры (этап 11b): пачка — эвристические фразы с id-диапазонами, модель режет поток
// на свои фразы текстом; номера слов находит расширение.
const asrCuesOf = (n: number): Cue[] =>
	Array.from({ length: n }, (_, i) => ({
		id: `${i * 3}-${i * 3 + 2}`,
		startMs: i * 1000,
		endMs: i * 1000 + 900,
		text: `w${i * 3} w${i * 3 + 1} w${i * 3 + 2}`,
	}));

const isAsr = (sent: Sent) => sent.system.includes("automatic captions");

// Валидный ответ на пачку автосубтитров: фразы по 4 слова, с заглавной и точкой.
function cutAll(sent: Sent): string {
	const words = (
		sent.text.split("Translate:\n")[1]?.split("\n\nContext after")[0] ?? ""
	).split(" ");
	const phrases = [];
	for (let i = 0; i < words.length; i += 4) {
		const text = words.slice(i, i + 4).join(" ");
		phrases.push({
			text: `${text.charAt(0).toUpperCase()}${text.slice(1)}.`,
			ru: `Фраза ${text}`,
			idioms: [],
		});
	}
	return JSON.stringify({ phrases });
}

describe.each([claude, gemini])("$name: автосубтитры", (stand) => {
	it("свой промпт: поток слов сплошным текстом, без #id", async () => {
		const { translator, sent } = stand.make(cutAll);
		await translator.translateBatch(asrCuesOf(2));
		expect(isAsr(sent[0] as Sent)).toBe(true);
		expect(sent[0]?.text).toContain("Translate:\nw0 w1 w2 w3 w4 w5");
		expect(sent[0]?.text).not.toMatch(/^#/m);
	});

	it("валидный ответ — фразы LLM с id-диапазонами и текстом `en`", async () => {
		const { translator } = stand.make(cutAll);
		const out = await translator.translateBatch(asrCuesOf(3));
		expect(out.failed).toEqual([]);
		expect(out.items.map((i) => [i.id, i.en])).toEqual([
			["0-3", "W0 w1 w2 w3."],
			["4-7", "W4 w5 w6 w7."],
			["8-8", "W8."],
		]);
	});

	// Одна фраза на 30 слов, запятая после 15-го: модель нарушила потолок в две строки.
	const longPhrase = (sent: Sent) => {
		const words = (
			sent.text.split("Translate:\n")[1]?.split("\n\nContext after")[0] ?? ""
		).split(" ");
		const text = `${words.slice(0, 15).join(" ")}, ${words.slice(15).join(" ")}.`;
		return JSON.stringify({
			phrases: [{ text, ru: "Первая часть, вторая часть.", idioms: [] }],
		});
	};
	const isDivide = (sent: Sent) => sent.text.startsWith("Sentence 1\nParts:");
	const divided = (...sentences: string[][]) =>
		JSON.stringify({ sentences: sentences.map((parts) => ({ parts })) });

	it("длинная фраза: части и по запросу свой перевод, usage `batch`", async () => {
		const usage = vi.fn<OnUsage>();
		const { translator, sent } = stand.make(
			(s) =>
				isDivide(s)
					? divided([" Первая часть, ", " вторая часть. "])
					: longPhrase(s),
			usage,
		);
		const out = await translator.translateBatch(asrCuesOf(10));
		expect(out.items.map((i) => [i.id, i.ru])).toEqual([
			["0-14", "Первая часть,"],
			["15-29", "вторая часть."],
		]);
		expect(sent).toHaveLength(2);
		expect(sent[1]?.text).toContain("1. w0 ");
		expect(sent[1]?.text).toContain("2. w15 ");
		expect(sent[1]?.text).toContain(
			"Translation:\nПервая часть, вторая часть.",
		);
		expect(usage.mock.calls.map((call) => call[1].kind)).toEqual([
			"batch",
			"batch",
		]);
	});

	it.each<[string, Reply]>([
		["мусор", "не JSON"],
		["не то число частей", divided(["всё"])],
		["пустая часть", divided(["всё", " "])],
		["не то число предложений", divided(["Раз,", "два."], ["Три,", "четыре."])],
		["отказ", { refusal: true }],
	])(
		"перевод не разделился (%s) — общий у частей, пачка цела",
		async (_, bad) => {
			const { translator } = stand.make((s) =>
				isDivide(s) ? bad : longPhrase(s),
			);
			const out = await translator.translateBatch(asrCuesOf(10));
			expect(out.failed).toEqual([]);
			expect(out.items.map((i) => i.ru)).toEqual([
				"Первая часть, вторая часть.",
				"Первая часть, вторая часть.",
			]);
		},
	);

	it("этап 36: две длинные фразы в пачке — запрос на деление один, сбой одной не портит другую", async () => {
		const { translator, sent } = stand.make((s) => {
			if (isDivide(s)) return divided(["Раз,", "два."], ["всё"]);
			const words = s.text.match(/\bw\d+/g) ?? [];
			const phrase = (from: number) =>
				`${words.slice(from, from + 15).join(" ")}, ${words.slice(from + 15, from + 30).join(" ")}.`;
			return JSON.stringify({
				phrases: [
					{ text: phrase(0), ru: "Раз, два.", idioms: [] },
					{ text: phrase(30), ru: "Три, четыре.", idioms: [] },
				],
			});
		});
		const out = await translator.translateBatch(asrCuesOf(20));
		expect(sent).toHaveLength(2);
		expect(sent[1]?.text).toContain("Sentence 2\nParts:\n1. w30 ");
		expect(out.items.map((i) => [i.id, i.ru])).toEqual([
			["0-14", "Раз,"],
			["15-29", "два."],
			["30-44", "Три, четыре."],
			["45-59", "Три, четыре."],
		]);
	});

	it("соседние фразы с одним переводом, но короткие — запроса нет", async () => {
		const { translator, sent } = stand.make(() =>
			JSON.stringify({
				phrases: [
					{ text: "W0 w1.", ru: "Да.", idioms: [] },
					{ text: "W2 w3 w4 w5.", ru: "Да.", idioms: [] },
				],
			}),
		);
		await translator.translateBatch(asrCuesOf(2));
		expect(sent).toHaveLength(1);
	});

	it("фразы не легли на слова дважды — пачка пополам, всё переведено", async () => {
		const { translator, sent } = stand.make((s, n) =>
			n <= 2
				? JSON.stringify({
						phrases: [{ text: "Something else.", ru: "Что-то", idioms: [] }],
					})
				: cutAll(s),
		);
		const out = await translator.translateBatch(asrCuesOf(10));
		expect(sent).toHaveLength(4);
		expect(out.failed).toEqual([]);
		expect(out.items.at(-1)?.id).toBe("27-29");
	});

	it("отказ всегда — эвристические фразы в failed с причиной refusal", async () => {
		const { translator } = stand.make(() => ({ refusal: true }));
		const out = await translator.translateBatch(asrCuesOf(2));
		expect(out.failed).toEqual([
			{ id: "0-2", reason: "refusal" },
			{ id: "3-5", reason: "refusal" },
		]);
	});

	it("дорожка целиком: нарезка в кэше; повторное открытие — 0 запросов, та же нарезка", async () => {
		const { store, rows } = memoryStore();
		const { translator, sent } = stand.make((s) =>
			isPrep(s) ? JSON.stringify(PREP) : cutAll(s),
		);
		const got: Record<string, CueTranslation> = {};
		const run = () =>
			translateTrack({
				translator,
				store,
				trackKey: "youtube:abc:en.asr",
				cues: asrCuesOf(12),
				signal: new AbortController().signal,
				onCues: (byCue) => Object.assign(got, byCue),
			});
		const first = await run();
		expect(first.failed).toBe(0);
		const record = rows.get(translationKey("youtube:abc:en.asr", stand.info));
		expect(Object.keys(record?.byCue ?? {})).toHaveLength(9);
		const requests = sent.length;
		for (const key of Object.keys(got)) delete got[key];

		const again = await run();
		expect(sent).toHaveLength(requests);
		expect(again).toMatchObject({ cached: 9, translated: 0 });
		expect(got["0-3"]).toMatchObject({ en: "W0 w1 w2 w3." });
	});

	it("отказ с запасным: строки запасного — под эвристическими id", async () => {
		const { store } = memoryStore();
		const { translator } = stand.make((s) =>
			isPrep(s) ? JSON.stringify(PREP) : { refusal: true },
		);
		const spare: Translator = {
			info: { provider: "chrome", model: "x", promptVersion: 1, kind: "local" },
			translateBatch: async (cues) => ({
				items: cues.map((c) => ({ id: c.id, ru: `chrome ${c.id}` })),
			}),
		};
		const got: Record<string, CueTranslation> = {};
		const out = await translateTrack({
			translator,
			store,
			trackKey: "youtube:abc:en.asr",
			cues: asrCuesOf(2),
			signal: new AbortController().signal,
			onCues: (byCue) => Object.assign(got, byCue),
			fallback: () => spare,
		});
		expect(out.fallback).toBe(2);
		expect(got).toEqual({
			"0-2": { ru: "chrome 0-2", idioms: [], fallback: "refusal" },
			"3-5": { ru: "chrome 3-5", idioms: [], fallback: "refusal" },
		});
	});
});

const scene = {
	cue: { id: "1", startMs: 1000, endMs: 1900, text: "He ran the show." },
	before: [{ id: "0", startMs: 0, endMs: 900, text: "Who was in charge?" }],
	after: [{ id: "2", startMs: 2000, endMs: 2900, text: "Like a boss." }],
	videoKey: "youtube:abc",
};

describe.each([claude, gemini, custom])(
	"$name: значение в сцене и объяснение",
	(stand) => {
		const metas = () => {
			const seen: UsageMeta[] = [];
			return {
				seen,
				onUsage: (_t: unknown, meta: UsageMeta) => seen.push(meta),
			};
		};

		it("значение в сцене: слово, реплика и по соседу с каждой стороны; usage `lookup`", async () => {
			const { seen, onUsage } = metas();
			const { translator, sent } = stand.make(
				() => JSON.stringify({ lemma: " run ", meaning: " руководить " }),
				onUsage,
			);
			const answer = await translator.lookup?.({ ...scene, term: "ran" });
			expect(answer).toEqual({ lemma: "run", meaning: "руководить" });
			expect(sent).toHaveLength(1);
			expect(sent[0]?.stream).toBeUndefined();
			expect(sent[0]?.text).toContain("Context before:\nWho was in charge?");
			expect(sent[0]?.text).toContain("Line:\nHe ran the show.");
			expect(sent[0]?.text).toContain("Context after:\nLike a boss.");
			expect(sent[0]?.text).toContain("Word: ran");
			expect(seen).toEqual([{ kind: "lookup", videoKey: "youtube:abc" }]);
		});

		it.each<[string, Reply]>([
			["мусор вместо JSON", "руководил"],
			["пустое значение", JSON.stringify({ lemma: "run", meaning: " " })],
			["отказ модели", { refusal: true }],
		])("значение в сцене: %s — ошибка, без повтора", async (_, bad) => {
			const { translator, sent } = stand.make(() => bad);
			await expect(
				translator.lookup?.({ ...scene, term: "ran" }),
			).rejects.toThrow(/значение в сцене/);
			expect(sent).toHaveLength(1);
		});

		it("объяснение потоком: куски по порядку, итог — их склейка; usage `explain`", async () => {
			const { seen, onUsage } = metas();
			const answer = "Run the show — руководить. Здесь это про начальника.";
			const { translator, sent } = stand.make(() => answer, onUsage);
			const deltas: string[] = [];
			const text = await translator.explain?.(scene, undefined, (d) =>
				deltas.push(d),
			);
			expect(sent[0]?.stream).toBe(true);
			expect(deltas.length).toBeGreaterThan(1);
			expect(deltas.join("")).toBe(answer);
			expect(text).toBe(answer);
			expect(sent[0]?.text).not.toContain("Word:");
			expect(seen).toEqual([{ kind: "explain", videoKey: "youtube:abc" }]);
		});

		it("объяснение: отказ модели — ошибка", async () => {
			const { translator } = stand.make(() => ({ refusal: true }));
			await expect(translator.explain?.(scene)).rejects.toThrow(/объяснение/);
		});

		it("объяснение: сбой сети — сбой с признаком network", async () => {
			const translator = stand.failing("network");
			await expect(translator.explain?.(scene)).rejects.toMatchObject({
				network: true,
			});
		});

		it("подготовка серии уходит и в слой 2: синопсис и глоссарий", async () => {
			const { translator, sent } = stand.make(() => "Объяснение.");
			await translator.explain?.({ ...scene, prep: PREP });
			expect(sent[0]?.text).toContain("Synopsis: Друзья в кафе.");
		});

		const DICTATION = [
			"Dictated phrase: He ran the show.",
			"Compared word by word:",
			"- expected “ran”, typed “run”",
		].join("\n");
		const asked = {
			...scene,
			dictation: DICTATION,
			turns: [{ role: "user" as const, text: "Explain my mistakes" }],
		};

		it("чат игры (Д6): свой промпт, отчёт в тексте, поток кусками; usage `chat`", async () => {
			const { seen, onUsage } = metas();
			const answer = "Слово **ran** — прошедшее время. Слышно «рэн».";
			const { translator, sent } = stand.make(() => answer, onUsage);
			const deltas: string[] = [];
			const text = await translator.chat?.(asked, undefined, (d) =>
				deltas.push(d),
			);
			expect(sent[0]?.system).toBe(PRACTICE_SYSTEM);
			expect(sent[0]?.stream).toBe(true);
			expect(sent[0]?.text).toContain(`Dictation:\n${DICTATION}`);
			expect(sent[0]?.text).toContain("Line:\nHe ran the show.");
			expect(sent[0]?.text).toContain("Learner: Explain my mistakes");
			expect(deltas.length).toBeGreaterThan(1);
			expect(deltas.join("")).toBe(answer);
			expect(text).toBe(answer);
			expect(seen).toEqual([{ kind: "chat", videoKey: "youtube:abc" }]);
		});

		it("чат попапа без отчёта — прежний промпт", async () => {
			const { translator, sent } = stand.make(() => "Ответ.");
			await translator.chat?.({
				...scene,
				term: "ran",
				turns: [
					{ role: "assistant", text: "Объяснение." },
					{ role: "user", text: "А ещё?" },
				],
			});
			expect(sent[0]?.system).toBe(CHAT_SYSTEM);
			expect(sent[0]?.text).not.toContain("Dictation:");
		});

		it("чат игры: отказ модели — ошибка", async () => {
			const { translator } = stand.make(() => ({ refusal: true }));
			await expect(translator.chat?.(asked)).rejects.toThrow(/чат/);
		});
	},
);
