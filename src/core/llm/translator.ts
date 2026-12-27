import { isAsrBatch, splitRuns } from "../asr";
import type { Cue } from "../cues";
import type { Translator } from "../ports";
import type { BatchItem, TranslatorInfo } from "../translation";
import type { Tokens, UsageKind } from "../usage";
import {
	type Parsed,
	parseAsrBatch,
	parseBatch,
	parseDivide,
	parseLookup,
	parsePrep,
} from "./parse";
import {
	ASR_SCHEMA,
	ASR_SYSTEM,
	asrBatchText,
	BATCH_SCHEMA,
	BATCH_SYSTEM,
	batchText,
	CHAT_SYSTEM,
	chatText,
	DIVIDE_SCHEMA,
	DIVIDE_SYSTEM,
	divideText,
	EXPLAIN_SYSTEM,
	explainText,
	LOOKUP_SCHEMA,
	LOOKUP_SYSTEM,
	lookupText,
	PRACTICE_SYSTEM,
	PREP_SCHEMA,
	PREP_SYSTEM,
	prepBlock,
	prepText,
} from "./prompt";
import {
	ASR_SYSTEM_EN,
	BATCH_SYSTEM_EN,
	CHAT_SYSTEM_EN,
	DIVIDE_SYSTEM_EN,
	EXPLAIN_SYSTEM_EN,
	LOOKUP_SYSTEM_EN,
	PRACTICE_SYSTEM_EN,
	PREP_SYSTEM_EN,
} from "./prompt-en";
import {
	asrSystem,
	batchSystem,
	chatSystem,
	divideSystem,
	explainSystem,
	isTemplatePair,
	lookupSystem,
	practiceSystem,
	prepSystem,
} from "./prompt-pair";
import { translateWithSplit } from "./split";

// Облачный переводчик (F4, F14) без SDK: промпты, разбор ответа, повтор и деление пачки — общие.
// Провайдер даёт только `ask`: один запрос к своему API.

/** Чей и какой запрос: по этому фон пишет строку `usage`. */
export interface UsageMeta {
	kind: UsageKind;
	videoKey?: string;
}

/** Токены каждого реального запроса, включая повторы и половинки пачки (`usage`, F4). */
export type OnUsage = (tokens: Tokens, meta: UsageMeta) => void;

export interface LlmRequest {
	system: string;
	/** Подготовка серии — общий префикс всех пачек дорожки: его кэширует API. */
	prep?: string;
	text: string;
	/** JSON Schema структурного вывода; нет — ответ простым текстом. */
	schema?: Record<string, unknown>;
	/** Потолок ответа вместе с мышлением; нет — свой у провайдера, под пачку. */
	maxTokens?: number;
	/** Ответ потоком (F13): куски текста по мере прихода; итог — весь текст, как без потока. */
	stream?: (delta: string) => void;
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

// Слой 2 попапа отвечает коротко: потолок с запасом на мышление, а не под пачку.
const LOOKUP_MAX_TOKENS = 1024;
const EXPLAIN_MAX_TOKENS = 1024;
const CHAT_MAX_TOKENS = 1024;

export function createLlmTranslator(
	info: TranslatorInfo,
	ask: LlmAsk,
): Translator {
	// Значения по-английски (27h) — свой набор промптов; схемы и разбор те же.
	const en = info.lang === "en";
	// Другие пары — шаблоны по паре: реплики (Я4a), слой 2 попапа и чаты (Я4b).
	const pair = { from: info.from ?? "en", to: info.lang ?? "ru" } as const;
	const template = isTemplatePair(pair);
	const P = {
		prep: template ? prepSystem(pair) : en ? PREP_SYSTEM_EN : PREP_SYSTEM,
		batch: template ? batchSystem(pair) : en ? BATCH_SYSTEM_EN : BATCH_SYSTEM,
		asr: template ? asrSystem(pair) : en ? ASR_SYSTEM_EN : ASR_SYSTEM,
		lookup: template
			? lookupSystem(pair)
			: en
				? LOOKUP_SYSTEM_EN
				: LOOKUP_SYSTEM,
		explain: template
			? explainSystem(pair)
			: en
				? EXPLAIN_SYSTEM_EN
				: EXPLAIN_SYSTEM,
		chat: template ? chatSystem(pair) : en ? CHAT_SYSTEM_EN : CHAT_SYSTEM,
		practice: template
			? practiceSystem(pair)
			: en
				? PRACTICE_SYSTEM_EN
				: PRACTICE_SYSTEM,
		divide: template
			? divideSystem(pair)
			: en
				? DIVIDE_SYSTEM_EN
				: DIVIDE_SYSTEM,
	};
	const parsed = async <T>(
		request: LlmRequest,
		parse: (text: string) => Parsed<T>,
		signal?: AbortSignal,
	): Promise<Parsed<T>> => {
		const answer = await ask(request, signal);
		return answer.ok ? parse(answer.text) : answer;
	};

	// Модель вернула фразы длиннее двух строк, мы их разрезали: переводы делит короткий запрос
	// (п. 150) — один на пачку, иначе у бесплатных тарифов кончился бы лимит в минуту (этап 36).
	// Не вышло — у частей остаётся общий перевод: это хуже, но не повод терять пачку.
	const divideRuns = async (
		runs: BatchItem[][],
		videoKey?: string,
		signal?: AbortSignal,
	): Promise<void> => {
		if (!runs.length) return;
		try {
			const answer = await parsed(
				{
					system: P.divide,
					text: divideText(
						runs.map((run) => ({
							parts: run.map((item) => item.en ?? ""),
							ru: run[0]?.ru ?? "",
						})),
					),
					schema: DIVIDE_SCHEMA,
					meta: { kind: "batch", videoKey },
				},
				(text) =>
					parseDivide(
						text,
						runs.map((run) => run.length),
					),
				signal,
			);
			if (!answer.ok) throw new Error(answer.reason);
			runs.forEach((run, k) => {
				const parts = answer.value[k];
				if (!parts)
					console.warn(
						`[Words EX] перевод фразы ${run[0]?.id} не разделился: не те части`,
					);
				run.forEach((item, i) => {
					item.ru = parts?.[i] ?? item.ru;
				});
			});
		} catch (error) {
			signal?.throwIfAborted();
			console.warn("[Words EX] переводы длинных фраз не разделились", error);
		}
	};

	return {
		info,
		async prepare(cues, signal, scope) {
			const answer = await parsed(
				{
					system: P.prep,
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
							system: asr ? P.asr : P.batch,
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
			if (asr) await divideRuns(splitRuns(items), context?.videoKey, signal);
			if (failed.length)
				console.warn(
					`[Words EX] ${info.label ?? info.provider} не перевёл фразы: ${failed.map((f) => `${f.id} (${f.reason})`).join(", ")}`,
				);
			return { items, failed };
		},
		// Слой 2 без повторов и запасного: один короткий запрос, сбой — «не получилось» в попапе.
		async lookup(req, signal) {
			const answer = await parsed(
				{
					system: P.lookup,
					...(req.prep && { prep: prepBlock(req.prep) }),
					text: lookupText(req),
					schema: LOOKUP_SCHEMA,
					maxTokens: LOOKUP_MAX_TOKENS,
					meta: { kind: "lookup", videoKey: req.videoKey },
				},
				parseLookup,
				signal,
			);
			if (!answer.ok) throw new Error(`значение в сцене: ${answer.reason}`);
			return answer.value;
		},
		async explain(req, signal, onText) {
			const answer = await ask(
				{
					system: P.explain,
					...(req.prep && { prep: prepBlock(req.prep) }),
					text: explainText(req),
					maxTokens: EXPLAIN_MAX_TOKENS,
					stream: (delta) => onText?.(delta),
					meta: { kind: "explain", videoKey: req.videoKey },
				},
				signal,
			);
			if (!answer.ok) throw new Error(`объяснение: ${answer.reason}`);
			const text = answer.text.trim();
			if (!text) throw new Error("объяснение: пустой ответ");
			return text;
		},
		// Мини-чат (27d): вопрос ученика по реплике, ответ потоком, без кэша. С отчётом — чат игры (Д6).
		async chat(req, signal, onText) {
			const answer = await ask(
				{
					system: req.dictation ? P.practice : P.chat,
					...(req.prep && { prep: prepBlock(req.prep) }),
					text: chatText(req),
					maxTokens: CHAT_MAX_TOKENS,
					stream: (delta) => onText?.(delta),
					meta: { kind: "chat", videoKey: req.videoKey },
				},
				signal,
			);
			if (!answer.ok) throw new Error(`чат: ${answer.reason}`);
			const text = answer.text.trim();
			if (!text) throw new Error("чат: пустой ответ");
			return text;
		},
	};
}
