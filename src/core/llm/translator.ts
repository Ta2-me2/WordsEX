import { isAsrBatch } from "../asr";
import type { Cue } from "../cues";
import type { Translator } from "../ports";
import type { TranslatorInfo } from "../translation";
import type { Tokens } from "../usage";
import { type Parsed, parseAsrBatch, parseBatch, parsePrep } from "./parse";
import {
	ASR_SCHEMA,
	ASR_SYSTEM,
	asrBatchText,
	BATCH_SCHEMA,
	BATCH_SYSTEM,
	batchText,
	PREP_SCHEMA,
	PREP_SYSTEM,
	prepBlock,
	prepText,
} from "./prompt";
import { translateWithSplit } from "./split";

// Облачный переводчик (F4, F14) без SDK: промпты, разбор ответа, повтор и деление пачки — общие.
// Провайдер даёт только `ask`: один запрос к своему API.

/** Чей и какой запрос: по этому фон пишет строку `usage`. */
export interface UsageMeta {
	kind: "prepare" | "batch";
	videoKey?: string;
}

/** Токены каждого реального запроса, включая повторы и половинки пачки (`usage`, F4). */
export type OnUsage = (tokens: Tokens, meta: UsageMeta) => void;

export interface LlmRequest {
	system: string;
	/** Подготовка серии — общий префикс всех пачек дорожки: его кэширует API. */
	prep?: string;
	text: string;
	/** JSON Schema структурного вывода. */
	schema: Record<string, unknown>;
	meta: UsageMeta;
}

/** Текст ответа на разбор или отказ модели и обрыв — тот же невалидный ответ. */
export type LlmAnswer =
	| { ok: true; text: string }
	| { ok: false; reason: string; refusal?: true };

/**
 * Один запрос к API. Сбой запроса (лимит, сеть, ключ) — исключение с полями
 * `ProviderFailure` (`core/retry.ts`); отмена — исключение как есть.
 */
export type LlmAsk = (
	request: LlmRequest,
	signal?: AbortSignal,
) => Promise<LlmAnswer>;

export function createLlmTranslator(
	info: TranslatorInfo,
	ask: LlmAsk,
): Translator {
	const parsed = async <T>(
		request: LlmRequest,
		parse: (text: string) => Parsed<T>,
		signal?: AbortSignal,
	): Promise<Parsed<T>> => {
		const answer = await ask(request, signal);
		return answer.ok ? parse(answer.text) : answer;
	};

	return {
		info,
		async prepare(cues, signal, scope) {
			const answer = await parsed(
				{
					system: PREP_SYSTEM,
					text: prepText(cues),
					schema: PREP_SCHEMA,
					meta: { kind: "prepare", videoKey: scope?.videoKey },
				},
				parsePrep,
				signal,
			);
			if (!answer.ok) throw new Error(`подготовка: ${answer.reason}`);
			return answer.value;
		},
		async translateBatch(cues, signal, context) {
			const prep = prepBlock(context?.prep);
			// Автосубтитры: модель ещё и режет поток на фразы (этап 11b).
			const asr = isAsrBatch(cues);
			const { items, failed } = await translateWithSplit(
				cues,
				{ before: context?.before ?? [], after: context?.after ?? [] },
				(part: readonly Cue[], around) =>
					parsed(
						{
							system: asr ? ASR_SYSTEM : BATCH_SYSTEM,
							prep,
							text: asr ? asrBatchText(part, around) : batchText(part, around),
							schema: asr ? ASR_SCHEMA : BATCH_SCHEMA,
							meta: { kind: "batch", videoKey: context?.videoKey },
						},
						(text) =>
							asr ? parseAsrBatch(text, part) : parseBatch(text, part),
						signal,
					),
				signal,
			);
			if (failed.length)
				console.warn(
					`[Words EX] ${info.label ?? info.provider} не перевёл фразы: ${failed.map((f) => `${f.id} (${f.reason})`).join(", ")}`,
				);
			return { items, failed };
		},
	};
}
