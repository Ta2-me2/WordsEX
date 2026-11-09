import type Anthropic from "@anthropic-ai/sdk";
import { createLlmTranslator, type OnUsage } from "../../core/llm/translator";
import type { Translator } from "../../core/ports";
import { failureOf, providerError, retryAfterOf } from "../../core/retry";
import type { TranslatorInfo } from "../../core/translation";
import type { Tokens } from "../../core/usage";

/** Claude Haiku 5.5 (F14, SPEC §6). Версия растёт с любой правкой промпта, схемы или поиска слов идиом. */
export const CLAUDE_INFO: TranslatorInfo = {
	provider: "anthropic",
	model: "claude-haiku-5-5",
	promptVersion: 3,
	kind: "cloud",
	label: "Claude Haiku 5.5",
	name: "Claude",
	vendor: "Anthropic",
	// Три пачки сразу: 45-минутная серия (~14 пачек) успевает за 2 мин (§8).
	parallel: 3,
	// Haiku 5.5 за 1M токенов (промпт до 100K): вход, выход, чтение и запись кэша на 5 мин.
	price: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};

const MAX_TOKENS = 16000;

/**
 * Ошибка SDK → поля сбоя для ядра. С кодом — HTTP-ответ, `Retry-After` из его заголовков.
 * Без кода (и без отмены) SDK бросает только `APIConnectionError`: связь оборвалась.
 */
function asFailure(error: unknown): Error {
	const { status } = failureOf(error);
	const message = error instanceof Error ? error.message : String(error);
	if (status === undefined) return providerError(message, { network: true });
	const headers = (error as { headers?: { get(name: string): string | null } })
		.headers;
	const retryAfterMs = retryAfterOf(
		typeof headers?.get === "function" ? headers : undefined,
	);
	return providerError(message, { status, retryAfterMs });
}

/** Поток ответа: куски текста и итоговое сообщение с токенами (SDK `MessageStream`). */
export interface MessageStreamLike {
	on(event: "text", listener: (delta: string) => void): unknown;
	finalMessage(): Promise<Anthropic.Message>;
}

/** Что берём у SDK: в фоне — настоящий клиент, в тестах — подделка. */
export interface MessagesClient {
	messages: {
		create(
			body: Anthropic.MessageCreateParamsNonStreaming,
			options?: { signal?: AbortSignal },
		): Promise<Anthropic.Message>;
		/** Для объяснения потоком (F13). Нет — ответ придёт одним куском. */
		stream?(
			body: Anthropic.MessageCreateParamsNonStreaming,
			options?: { signal?: AbortSignal },
		): MessageStreamLike;
	};
}

/** Токены ответа в формате `usage`: вход без кэша, выход, чтение и запись кэша. */
export const claudeTokens = (usage: Anthropic.Usage): Tokens => ({
	input: usage.input_tokens,
	output: usage.output_tokens,
	cacheRead: usage.cache_read_input_tokens ?? 0,
	cacheWrite: usage.cache_creation_input_tokens ?? 0,
});

/** Переводчик на Claude. Живёт в service worker: ключ не уходит на страницу. */
export function createClaudeTranslator(
	client: MessagesClient,
	onUsage?: OnUsage,
	/** `info` от вкладки: с ним — язык значений (27h). Нет — Claude с русскими значениями. */
	info: TranslatorInfo = CLAUDE_INFO,
): Translator {
	return createLlmTranslator(info, async (request, signal) => {
		// Подготовка — первым блоком: общий префикс всех пачек дорожки, его кэширует API.
		const content: Anthropic.TextBlockParam[] = [
			...(request.prep !== undefined
				? [
						{
							type: "text" as const,
							text: request.prep,
							cache_control: { type: "ephemeral" as const },
						},
					]
				: []),
			{ type: "text", text: request.text },
		];
		const body: Anthropic.MessageCreateParamsNonStreaming = {
			model: CLAUDE_INFO.model,
			max_tokens: request.maxTokens ?? MAX_TOKENS,
			// Thinking у Haiku 5.5 адаптивный по умолчанию; `low` — меньше думать на простой задаче.
			output_config: {
				effort: "low",
				...(request.schema && {
					format: { type: "json_schema", schema: request.schema },
				}),
			},
			system: request.system,
			messages: [{ role: "user", content }],
		};
		let message: Anthropic.Message;
		try {
			const { stream } = request;
			if (stream && client.messages.stream) {
				const answer = client.messages.stream(body, { signal });
				answer.on("text", stream);
				message = await answer.finalMessage();
			} else {
				message = await client.messages.create(body, { signal });
				const text = textOf(message);
				if (stream && text) stream(text);
			}
		} catch (error) {
			if (signal?.aborted) throw error;
			throw asFailure(error);
		}
		onUsage?.(claudeTokens(message.usage), request.meta);
		// Отказ модели и обрыв по длине — тот же невалидный ответ: повтор, потом деление.
		if (message.stop_reason !== "end_turn")
			return {
				ok: false,
				reason: `stop_reason ${message.stop_reason}`,
				...(message.stop_reason === "refusal" && { refusal: true as const }),
			};
		return { ok: true, text: textOf(message) };
	});
}

const textOf = (message: Anthropic.Message) =>
	message.content
		.flatMap((block) => (block.type === "text" ? [block.text] : []))
		.join("");
