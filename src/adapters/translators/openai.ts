import {
	createLlmTranslator,
	type LlmAnswer,
	type LlmRequest,
	type OnUsage,
} from "../../core/llm/translator";
import type { Translator } from "../../core/ports";
import { providerError, retryAfterOf } from "../../core/retry";
import type { TranslatorInfo } from "../../core/translation";
import type { Tokens } from "../../core/usage";

// Custom API (27i, DECISIONS п. 239): любой сервер с протоколом OpenAI Chat Completions — OpenAI,
// OpenRouter, Groq, DeepSeek, свой. Без SDK: запрос — обычный `fetch` из фона. Модуль тянет и
// контент-скрипт (выбор переводчика), поэтому здесь ничего тяжёлого.
// Адрес, имя ключа и пресеты — как в Words (`Model/APIConnection.swift`).

/** Сервисы, что «Settings» предлагает в один клик (как `APIPreset.all` в Words, без локальных). */
export const CUSTOM_PRESETS: { name: string; address: string }[] = [
	{ name: "OpenAI", address: "https://api.openai.com/v1" },
	{ name: "OpenRouter", address: "https://openrouter.ai/api/v1" },
	{ name: "Groq", address: "https://api.groq.com/openai/v1" },
	{ name: "DeepSeek", address: "https://api.deepseek.com/v1" },
];

/** Этот Mac: по `http` ключ не уходит в сеть открытым текстом, а ключ серверу здесь не нужен. */
function isLocalHost(host: string): boolean {
	const h = host.toLowerCase();
	return (
		h === "localhost" ||
		h === "127.0.0.1" ||
		h === "[::1]" ||
		h === "::1" ||
		h.endsWith(".localhost")
	);
}

/**
 * Адрес сервера без хвостовых `/` и без `/chat/completions`, если его вставили целиком.
 * Годен `https`, а `http` — только для этого Mac; иначе `null`.
 */
export function normalizeBase(address: string): string | null {
	let text = address.trim();
	while (text.endsWith("/")) text = text.slice(0, -1);
	text = text.replace(/\/chat\/completions$/i, "");
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		return null;
	}
	if (!url.hostname) return null;
	if (url.protocol === "http:") {
		if (!isLocalHost(url.hostname)) return null;
	} else if (url.protocol !== "https:") return null;
	let path = url.pathname;
	while (path.endsWith("/")) path = path.slice(0, -1);
	return url.origin + path;
}

/** Сервер на этом Mac: ключ не обязателен. */
export const isThisMac = (base: string) => isLocalHost(new URL(base).hostname);

export const hostOf = (base: string) => new URL(base).hostname.toLowerCase();

/** Имя ключа в Keychain Words: один ключ на провайдера и хост (27i-c). */
export const keyAccount = (
	provider: "openai" | "anthropic" | "gemini",
	base: string,
) => `${provider}@${hostOf(base)}`;

/** Право на адрес (`optional_host_permissions`): весь хост, без пути. */
export const originPattern = (base: string) => {
	const url = new URL(base);
	return `${url.protocol}//${url.hostname}/*`;
};

/** Как человек зовёт сервис: имя пресета по хосту и порту, иначе хост. */
export function serviceName(base: string): string {
	const url = new URL(base);
	const known = CUSTOM_PRESETS.find((preset) => {
		const p = new URL(preset.address);
		return p.hostname === url.hostname && p.port === url.port;
	});
	return known?.name ?? url.hostname.toLowerCase();
}

/**
 * `info` Custom API: модель и адрес — в ключе кэша. Цены нет — расширение её не знает: вопрос
 * перед переводом серии показывает только токены (DECISIONS п. 240). Версия растёт с любой
 * правкой промпта или разбора ответа.
 */
export function customInfo(base: string, model: string): TranslatorInfo {
	return {
		provider: "custom",
		model,
		endpoint: base,
		promptVersion: 1,
		kind: "cloud",
		label: model,
		name: model,
		vendor: serviceName(base),
		parallel: 3,
	};
}

/**
 * JSON из ответа модели без структурного вывода: без мыслей `<think>`, без обёртки ```json,
 * от первой `{` до последней `}`.
 */
export function extractJson(text: string): string {
	let s = text.replace(/<think>.*?<\/think>/gs, "");
	const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
	if (fenced?.[1] !== undefined) s = fenced[1];
	const from = s.indexOf("{");
	const to = s.lastIndexOf("}");
	if (from >= 0 && to > from) return s.slice(from, to + 1);
	return s.trim();
}

/**
 * Что понимает сервер. Начинаем с полного набора; на 400/422 с названием поля в ответе убираем
 * его и повторяем. Помним на адрес до перезапуска фона.
 */
interface Compat {
	schema: boolean;
	maxParam: "max_tokens" | "max_completion_tokens";
	usage: boolean;
}

const compat = new Map<string, Compat>();

/** Забыть, что поняли о серверах (тесты). */
export const forgetCompat = () => compat.clear();

const compatOf = (base: string): Compat => {
	let c = compat.get(base);
	if (!c) {
		c = { schema: true, maxParam: "max_tokens", usage: true };
		compat.set(base, c);
	}
	return c;
};

/** Подстроиться под ответ 400/422; нечего подстроить — `false`. */
function adapt(c: Compat, body: string): boolean {
	const text = body.toLowerCase();
	if (text.includes("max_tokens") || text.includes("max_completion_tokens")) {
		if (c.maxParam === "max_completion_tokens") return false;
		c.maxParam = "max_completion_tokens";
		return true;
	}
	if (
		c.schema &&
		(text.includes("response_format") || text.includes("json_schema"))
	) {
		c.schema = false;
		return true;
	}
	if (c.usage && text.includes("stream_options")) {
		c.usage = false;
		return true;
	}
	return false;
}

// Та же фраза, что дописывает Words (BRIDGE.md, `ai.ask`).
const SCHEMA_HINT =
	"\n\nAnswer with JSON only, with no Markdown and no code fences, matching this JSON Schema:\n";

const MAX_TOKENS = 16000;
const MAX_ADAPTS = 3;
const DEFAULT_TIMEOUT_MS = 90_000;

interface OpenAiUsage {
	prompt_tokens?: number;
	completion_tokens?: number;
	prompt_tokens_details?: { cached_tokens?: number };
}

interface OpenAiChoice {
	message?: { content?: string | null; refusal?: string | null };
	delta?: { content?: string | null; refusal?: string | null };
	finish_reason?: string | null;
}

/** Токены ответа в формате `usage`: кэш промпта входит в `prompt_tokens`. */
export function openAiTokens(usage: OpenAiUsage): Tokens {
	const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
	return {
		input: (usage.prompt_tokens ?? 0) - cached,
		output: usage.completion_tokens ?? 0,
		cacheRead: cached,
		cacheWrite: 0,
	};
}

function bodyOf(
	model: string,
	request: LlmRequest,
	c: Compat,
): Record<string, unknown> {
	const { schema, stream } = request;
	const system =
		schema && !c.schema
			? `${request.system}${SCHEMA_HINT}${JSON.stringify(schema)}`
			: request.system;
	// Подготовка — первой: общий префикс пачек дорожки, его кэширует сервер.
	const user =
		request.prep !== undefined
			? `${request.prep}\n\n${request.text}`
			: request.text;
	return {
		model,
		messages: [
			{ role: "system", content: system },
			{ role: "user", content: user },
		],
		[c.maxParam]: request.maxTokens ?? MAX_TOKENS,
		...(schema &&
			c.schema && {
				response_format: {
					type: "json_schema",
					json_schema: { name: "answer", schema, strict: false },
				},
			}),
		...(stream && {
			stream: true,
			...(c.usage && { stream_options: { include_usage: true } }),
		}),
	};
}

/** Поток SSE: куски — в `onText`; итог — текст, причина остановки, отказ и токены. */
async function readStream(
	body: ReadableStream<Uint8Array>,
	onText: (delta: string) => void,
): Promise<{
	text: string;
	finish?: string | null;
	refusal: boolean;
	usage?: OpenAiUsage;
}> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let text = "";
	let finish: string | null | undefined;
	let refusal = false;
	let usage: OpenAiUsage | undefined;
	let done = false;
	const line = (raw: string) => {
		const l = raw.trim();
		if (!l.startsWith("data:")) return;
		const data = l.slice(5).trim();
		if (data === "[DONE]") {
			done = true;
			return;
		}
		let chunk: { choices?: OpenAiChoice[]; usage?: OpenAiUsage | null };
		try {
			chunk = JSON.parse(data);
		} catch {
			return;
		}
		if (chunk.usage) usage = chunk.usage;
		const choice = chunk.choices?.[0];
		if (!choice) return;
		const delta = choice.delta?.content;
		if (delta) {
			text += delta;
			onText(delta);
		}
		if (choice.delta?.refusal) refusal = true;
		if (choice.finish_reason) finish = choice.finish_reason;
	};
	while (!done) {
		const { value, done: end } = await reader.read();
		if (end) break;
		buffer += decoder.decode(value, { stream: true });
		let nl = buffer.indexOf("\n");
		while (nl >= 0) {
			line(buffer.slice(0, nl));
			buffer = buffer.slice(nl + 1);
			nl = buffer.indexOf("\n");
		}
	}
	if (buffer) line(buffer);
	if (done) await reader.cancel().catch(() => {});
	return { text, finish, refusal, usage };
}

/** Что берём у Custom API: адрес, ключ; `fetch` и таймаут — подмена в тестах. */
export interface OpenAiConfig {
	base: string;
	key: string;
	fetch?: typeof fetch;
	timeoutMs?: number;
}

const headersOf = (key: string): Record<string, string> => ({
	"content-type": "application/json",
	...(key && { authorization: `Bearer ${key}` }),
});

/** Переводчик на Custom API. Живёт в service worker: ключ не уходит на страницу. */
export function createOpenAiTranslator(
	cfg: OpenAiConfig,
	info: TranslatorInfo,
	onUsage?: OnUsage,
): Translator {
	const fetchFn = cfg.fetch ?? ((input, init) => fetch(input, init));
	const timeoutMs = cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const c = compatOf(cfg.base);

	const ask = async (
		request: LlmRequest,
		signal?: AbortSignal,
	): Promise<LlmAnswer> => {
		const timeout = AbortSignal.timeout(timeoutMs);
		const both = signal ? AbortSignal.any([signal, timeout]) : timeout;
		const failed = (error: unknown): Error => {
			if (signal?.aborted) return error as Error;
			const message = error instanceof Error ? error.message : String(error);
			return providerError(timeout.aborted ? "timeout" : message, {
				network: true,
			});
		};

		let res: Response | undefined;
		for (let attempt = 0; ; attempt++) {
			try {
				res = await fetchFn(`${cfg.base}/chat/completions`, {
					method: "POST",
					headers: headersOf(cfg.key),
					body: JSON.stringify(bodyOf(info.model, request, c)),
					signal: both,
				});
			} catch (error) {
				throw failed(error);
			}
			if (res.ok) break;
			const text = await res.text().catch(() => "");
			if (
				(res.status === 400 || res.status === 422) &&
				attempt < MAX_ADAPTS &&
				adapt(c, text)
			) {
				console.info(
					`[Words EX] ${info.label ?? info.provider}: сервер не понял запрос, пробуем проще`,
					{ ...c },
				);
				continue;
			}
			throw providerError(`${res.status} ${text.slice(0, 300)}`, {
				status: res.status,
				retryAfterMs: retryAfterOf(res.headers),
			});
		}

		let text: string;
		let finish: string | null | undefined;
		let refusal = false;
		let usage: OpenAiUsage | undefined;
		try {
			const { stream } = request;
			if (stream && res.body) {
				const read = await readStream(res.body, stream);
				({ text, finish, refusal, usage } = read);
			} else {
				const json = (await res.json()) as {
					choices?: OpenAiChoice[];
					usage?: OpenAiUsage;
				};
				const choice = json.choices?.[0];
				text = choice?.message?.content ?? "";
				finish = choice?.finish_reason;
				refusal = Boolean(choice?.message?.refusal);
				usage = json.usage;
				if (stream && text) stream(text);
			}
		} catch (error) {
			throw failed(error);
		}
		if (usage) onUsage?.(openAiTokens(usage), request.meta);
		if (refusal || finish === "content_filter")
			return {
				ok: false,
				reason: `finish_reason ${finish ?? "refusal"}`,
				refusal: true,
			};
		// В потоке причину шлют не все серверы: без неё ответ считаем целым.
		const whole =
			finish === "stop" ||
			(request.stream !== undefined &&
				(finish === null || finish === undefined));
		if (!whole)
			return { ok: false, reason: `finish_reason ${finish ?? "нет ответа"}` };
		return { ok: true, text: request.schema ? extractJson(text) : text };
	};

	return createLlmTranslator(info, ask);
}

/** Итог «Check connection» (27i-b). */
export type ModelCheck =
	| { kind: "ok"; models: string[] }
	| { kind: "bad-key" }
	| { kind: "no-access" }
	| { kind: "no-answer" }
	| { kind: "http"; status: number };

const CHECK_TIMEOUT_MS = 10_000;

/** Модели сервера (`GET /models`): заодно проверка адреса и ключа. */
export async function listModels(
	base: string,
	key: string,
	fetchFn: typeof fetch = (input, init) => fetch(input, init),
): Promise<ModelCheck> {
	let res: Response;
	try {
		res = await fetchFn(`${base}/models`, {
			headers: headersOf(key),
			signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
		});
	} catch {
		return { kind: "no-answer" };
	}
	if (res.status === 401) return { kind: "bad-key" };
	if (res.status === 403) return { kind: "no-access" };
	if (!res.ok) return { kind: "http", status: res.status };
	try {
		const data = (await res.json()) as { data?: { id?: unknown }[] };
		const models = (data.data ?? [])
			.map((m) => m.id)
			.filter((id): id is string => typeof id === "string")
			.sort();
		return { kind: "ok", models };
	} catch {
		return { kind: "no-answer" };
	}
}
