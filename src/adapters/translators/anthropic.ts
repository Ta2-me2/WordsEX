import type Anthropic from "@anthropic-ai/sdk";
import type { Cue } from "../../core/cues";
import { type Parsed, parseBatch, parsePrep } from "../../core/llm/parse";
import {
	BATCH_SCHEMA,
	BATCH_SYSTEM,
	batchText,
	PREP_SCHEMA,
	PREP_SYSTEM,
	prepBlock,
	prepText,
} from "../../core/llm/prompt";
import { translateWithSplit } from "../../core/llm/split";
import type { Translator } from "../../core/ports";
import { failureOf, providerError, retryAfterOf } from "../../core/retry";
import type { TranslatorInfo } from "../../core/translation";

/** Claude Haiku 5.5 (F14, SPEC §6). Версия растёт с любой правкой промпта, схемы или поиска слов идиом. */
export const CLAUDE_INFO: TranslatorInfo = {
	provider: "anthropic",
	model: "claude-haiku-5-5",
	promptVersion: 3,
	kind: "cloud",
	label: "Claude Haiku 5.5",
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

/** Что берём у SDK: в фоне — настоящий клиент, в тестах — подделка. */
export interface MessagesClient {
	messages: {
		create(
			body: Anthropic.MessageCreateParamsNonStreaming,
			options?: { signal?: AbortSignal },
		): Promise<Anthropic.Message>;
	};
}

/** Чей и какой запрос: по этому фон пишет строку `usage`. */
export interface UsageMeta {
	kind: "prepare" | "batch";
	videoKey?: string;
}

/** Переводчик на Claude. Живёт в service worker: ключ не уходит на страницу. */
export function createClaudeTranslator(
	client: MessagesClient,
	/** Токены каждого реального запроса, включая повторы и половинки пачки (`usage`, F4). */
	onUsage?: (usage: Anthropic.Usage, meta: UsageMeta) => void,
): Translator {
	const ask = async <T>(
		request: {
			system: string;
			content: Anthropic.TextBlockParam[];
			schema: Record<string, unknown>;
		},
		parse: (text: string) => Parsed<T>,
		meta: UsageMeta,
		signal?: AbortSignal,
	): Promise<Parsed<T>> => {
		let message: Anthropic.Message;
		try {
			message = await client.messages.create(
				{
					model: CLAUDE_INFO.model,
					max_tokens: MAX_TOKENS,
					// Thinking у Haiku 5.5 адаптивный по умолчанию; `low` — меньше думать на простой задаче.
					output_config: {
						effort: "low",
						format: { type: "json_schema", schema: request.schema },
					},
					system: request.system,
					messages: [{ role: "user", content: request.content }],
				},
				{ signal },
			);
		} catch (error) {
			if (signal?.aborted) throw error;
			throw asFailure(error);
		}
		onUsage?.(message.usage, meta);
		// Отказ модели и обрыв по длине — тот же невалидный ответ: повтор, потом деление.
		if (message.stop_reason !== "end_turn")
			return {
				ok: false,
				reason: `stop_reason ${message.stop_reason}`,
				...(message.stop_reason === "refusal" && { refusal: true as const }),
			};
		const text = message.content
			.flatMap((block) => (block.type === "text" ? [block.text] : []))
			.join("");
		return parse(text);
	};

	return {
		info: CLAUDE_INFO,
		async prepare(cues, signal, scope) {
			const answer = await ask(
				{
					system: PREP_SYSTEM,
					content: [{ type: "text", text: prepText(cues) }],
					schema: PREP_SCHEMA,
				},
				parsePrep,
				{ kind: "prepare", videoKey: scope?.videoKey },
				signal,
			);
			if (!answer.ok) throw new Error(`подготовка: ${answer.reason}`);
			return answer.value;
		},
		async translateBatch(cues, signal, context) {
			// Подготовка — общий префикс всех пачек дорожки: его кэширует API.
			const prep: Anthropic.TextBlockParam = {
				type: "text",
				text: prepBlock(context?.prep),
				cache_control: { type: "ephemeral" },
			};
			const { items, failed } = await translateWithSplit(
				cues,
				{ before: context?.before ?? [], after: context?.after ?? [] },
				(part: readonly Cue[], around) =>
					ask(
						{
							system: BATCH_SYSTEM,
							content: [prep, { type: "text", text: batchText(part, around) }],
							schema: BATCH_SCHEMA,
						},
						(text) => parseBatch(text, part),
						{ kind: "batch", videoKey: context?.videoKey },
						signal,
					),
				signal,
			);
			if (failed.length)
				console.warn(
					`[Words EX] Claude не перевёл фразы: ${failed.map((f) => `${f.id} (${f.reason})`).join(", ")}`,
				);
			return { items, failed };
		},
	};
}
