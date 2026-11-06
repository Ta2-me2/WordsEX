import type {
	FinishReason,
	GenerateContentParameters,
	GenerateContentResponse,
	HarmBlockThreshold,
	HarmCategory,
	ThinkingConfig,
	ThinkingLevel,
} from "@google/genai";
import {
	createLlmTranslator,
	type LlmRequest,
	type OnUsage,
} from "../../core/llm/translator";
import type { Translator } from "../../core/ports";
import { sharedLimiter } from "../../core/rate-limit";
import { failureOf, providerError } from "../../core/retry";
import type { TranslatorInfo } from "../../core/translation";
import type { Tokens } from "../../core/usage";

// Из SDK здесь только типы: модуль тянет и контент-скрипт (выбор переводчика), а SDK нужен
// только фону. Поэтому значения перечислений — строками.

export type GeminiModel = "gemini-3.5-flash-lite" | "gemini-2.5-flash-lite";

export const DEFAULT_GEMINI_MODEL: GeminiModel = "gemini-3.5-flash-lite";

/**
 * Цены за 1M токенов — со страницы Google на 26.10.2026; неявный кэш не берёт плату за запись.
 * `freeRpm` — запросов в минуту на бесплатном тарифе (AI Studio, «Rate Limit», 05.11.2026).
 */
const MODELS: Record<
	GeminiModel,
	{
		label: string;
		price: TranslatorInfo["price"];
		thinking: ThinkingConfig;
		freeRpm: number;
	}
> = {
	"gemini-3.5-flash-lite": {
		label: "Gemini 3.5 Flash-Lite",
		price: { input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0 },
		// Выключить мышление у 3.5 нельзя; `minimal` — меньше всего.
		thinking: { thinkingLevel: "MINIMAL" as ThinkingLevel },
		freeRpm: 15,
	},
	"gemini-2.5-flash-lite": {
		label: "Gemini 2.5 Flash-Lite",
		price: { input: 0.1, output: 0.4, cacheRead: 0.01, cacheWrite: 0 },
		thinking: { thinkingBudget: 0 },
		freeRpm: 15,
	},
};

export const GEMINI_MODELS = Object.keys(MODELS) as GeminiModel[];

export const isGeminiModel = (v: unknown): v is GeminiModel =>
	typeof v === "string" && v in MODELS;

/**
 * Gemini Flash-Lite (F14). Версия растёт с любой правкой промпта, схемы или поиска слов идиом.
 * Бесплатный тариф (решение 26.10.2026): цена 0 и одна пачка за раз — лимит у него в запросах
 * в минуту. Ключ кэша у тарифов общий: перевод тот же. `rpm` на один меньше лимита: запас под
 * расхождение часов с Google.
 */
export function geminiInfo(
	model: GeminiModel = DEFAULT_GEMINI_MODEL,
	free = false,
): TranslatorInfo {
	const { label, price, freeRpm } = MODELS[model];
	return {
		provider: "gemini",
		model,
		promptVersion: 1,
		kind: "cloud",
		label: free ? `${label} (бесплатно)` : label,
		name: "Gemini",
		vendor: "Gemini",
		parallel: free ? 1 : 3,
		...(free && { rpm: freeRpm - 1 }),
		price: free ? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } : price,
	};
}

const MAX_TOKENS = 16000;

// Мат и грубость сохраняются (F4 «Регистр»): фильтры выключены везде, где API это позволяет.
const SAFETY = (
	[
		"HARM_CATEGORY_HARASSMENT",
		"HARM_CATEGORY_HATE_SPEECH",
		"HARM_CATEGORY_SEXUALLY_EXPLICIT",
		"HARM_CATEGORY_DANGEROUS_CONTENT",
	] as HarmCategory[]
).map((category) => ({ category, threshold: "OFF" as HarmBlockThreshold }));

// Остановка из-за содержимого — отказ модели; прочее (обрыв по длине и т. п.) — невалидный ответ.
const REFUSALS = new Set<string>([
	"SAFETY",
	"PROHIBITED_CONTENT",
	"BLOCKLIST",
	"SPII",
	"RECITATION",
]);

/**
 * Пауза перед повтором из тела ошибки 429: `RetryInfo.retryDelay` вида «17s».
 * Заголовка `Retry-After` Google не шлёт; SDK кладёт тело ответа в `message`.
 */
export function retryDelayOf(message: string): number | undefined {
	const from = message.indexOf("{");
	if (from < 0) return undefined;
	try {
		const body = JSON.parse(message.slice(from)) as {
			error?: { details?: { retryDelay?: unknown }[] };
		};
		for (const detail of body.error?.details ?? []) {
			const m = /^(\d+(?:\.\d+)?)s$/.exec(String(detail.retryDelay ?? ""));
			if (m) return Math.round(Number(m[1]) * 1000);
		}
	} catch {}
	return undefined;
}

/**
 * Какой лимит кончился, из тела ошибки 429: `QuotaFailure.violations[].quotaId` вида
 * `GenerateRequestsPerMinutePerProjectPerModel-FreeTier` или `…PerDay…`.
 */
export function quotaOf(message: string): "minute" | "day" | undefined {
	const from = message.indexOf("{");
	if (from < 0) return undefined;
	try {
		const body = JSON.parse(message.slice(from)) as {
			error?: { details?: { violations?: { quotaId?: unknown }[] }[] };
		};
		const ids = (body.error?.details ?? []).flatMap((detail) =>
			(detail.violations ?? []).map((v) => String(v.quotaId ?? "")),
		);
		if (ids.some((id) => id.includes("PerDay"))) return "day";
		if (ids.some((id) => id.includes("PerMinute"))) return "minute";
	} catch {}
	return undefined;
}

/**
 * Ошибка SDK → поля сбоя для ядра. С кодом — HTTP-ответ (`ApiError`). Без кода (и без отмены) —
 * fetch не дошёл или истёк таймаут: связь оборвалась.
 */
function asFailure(error: unknown): Error {
	const { status } = failureOf(error);
	const message = error instanceof Error ? error.message : String(error);
	if (status === undefined) return providerError(message, { network: true });
	return providerError(message, {
		status,
		retryAfterMs: status === 429 ? retryDelayOf(message) : undefined,
		quota: status === 429 ? quotaOf(message) : undefined,
	});
}

/** Токены ответа в формате `usage`: неявный кэш входит в `promptTokenCount`, мысли — в выход. */
export function geminiTokens(
	usage: GenerateContentResponse["usageMetadata"],
): Tokens {
	const cached = usage?.cachedContentTokenCount ?? 0;
	return {
		input: (usage?.promptTokenCount ?? 0) - cached,
		output:
			(usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0),
		cacheRead: cached,
		cacheWrite: 0,
	};
}

/** Что берём у SDK: в фоне — настоящий клиент, в тестах — подделка. */
export interface GenerateClient {
	models: {
		generateContent(
			params: GenerateContentParameters,
		): Promise<GenerateContentResponse>;
		/** Для объяснения потоком (F13). Нет — ответ придёт одним куском. */
		generateContentStream?(
			params: GenerateContentParameters,
		): Promise<AsyncGenerator<GenerateContentResponse>>;
	};
}

// Мысли модели приходят частями с `thought`: в ответ они не входят.
const textOf = (response: GenerateContentResponse) =>
	(response.candidates?.[0]?.content?.parts ?? [])
		.flatMap((part) => (!part.thought && part.text ? [part.text] : []))
		.join("");

/**
 * Поток ответа (F13): куски текста — в `onText`; итог — склеенный текст и последний чанк, в нём
 * токены за весь ответ и причина остановки.
 */
async function streamed(
	chunks: AsyncGenerator<GenerateContentResponse>,
	onText: (delta: string) => void,
): Promise<{ last: GenerateContentResponse | undefined; text: string }> {
	let last: GenerateContentResponse | undefined;
	let text = "";
	for await (const chunk of chunks) {
		last = chunk;
		const delta = textOf(chunk);
		if (!delta) continue;
		text += delta;
		onText(delta);
	}
	return { last, text };
}

// Перегрузка 3.5 (503 «high demand», 05.11.2026): запрос сразу уходит запасной модели, а 3.5
// минуту не трогаем. Ждать повторов на каждой пачке дольше: перевод отстаёт от видео.
const BACKUP: Partial<Record<GeminiModel, GeminiModel>> = {
	"gemini-3.5-flash-lite": "gemini-2.5-flash-lite",
};
const OVERLOAD_PAUSE_MS = 60_000;
const overloadedUntil = new Map<GeminiModel, number>();
// Запасная недоступна этому ключу (404: 2.5 закрыта для новых аккаунтов, 05.11.2026) — до
// перезапуска фона не пробуем её, а ошибку перегрузки отдаём повторам ядра.
const unavailable = new Set<GeminiModel>();

/** Забыть перегрузку и недоступность моделей (тесты). */
export const forgetOverload = () => {
	overloadedUntil.clear();
	unavailable.clear();
};

/** Переводчик на Gemini. Живёт в service worker: ключ не уходит на страницу. */
export function createGeminiTranslator(
	client: GenerateClient,
	info: TranslatorInfo = geminiInfo(),
	onUsage?: OnUsage,
	now: () => number = Date.now,
): Translator {
	const primary = isGeminiModel(info.model) ? info.model : DEFAULT_GEMINI_MODEL;
	const backup = BACKUP[primary];
	// Квота бесплатного тарифа — на модель: её делят все вкладки, перевод, подготовка и попап.
	const limiterOf = (model: GeminiModel) =>
		info.rpm ? sharedLimiter(model, info.rpm) : undefined;

	const send = async (
		model: GeminiModel,
		request: LlmRequest,
		signal?: AbortSignal,
	): Promise<{ response?: GenerateContentResponse; text: string }> => {
		const params: GenerateContentParameters = {
			model,
			// Подготовка — первой частью: общий префикс пачек дорожки, его кэширует API сам.
			contents: [
				{
					role: "user",
					parts: [
						...(request.prep !== undefined ? [{ text: request.prep }] : []),
						{ text: request.text },
					],
				},
			],
			config: {
				systemInstruction: request.system,
				...(request.schema && {
					responseMimeType: "application/json",
					responseJsonSchema: request.schema,
				}),
				thinkingConfig: MODELS[model].thinking,
				safetySettings: SAFETY,
				maxOutputTokens: request.maxTokens ?? MAX_TOKENS,
				abortSignal: signal,
			},
		};
		// Попап ждёт человек: вне очереди пачек и с запасом мест в окне (27c).
		const urgent =
			request.meta.kind === "lookup" ||
			request.meta.kind === "explain" ||
			request.meta.kind === "chat";
		await limiterOf(model)?.acquire(signal, urgent);
		try {
			const { stream } = request;
			if (stream && client.models.generateContentStream) {
				const { last, text } = await streamed(
					await client.models.generateContentStream(params),
					stream,
				);
				return { response: last, text };
			}
			const response = await client.models.generateContent(params);
			const text = textOf(response);
			if (stream && text) stream(text);
			return { response, text };
		} catch (error) {
			if (signal?.aborted) throw error;
			throw asFailure(error);
		}
	};

	/** Запасная, а если она недоступна ключу — ошибка основной `cause`. */
	const sendBackup = async (
		model: GeminiModel,
		request: LlmRequest,
		cause: unknown,
		signal?: AbortSignal,
	) => {
		try {
			return await send(model, request, signal);
		} catch (error) {
			if (signal?.aborted || failureOf(error).status !== 404) throw error;
			unavailable.add(model);
			overloadedUntil.delete(primary);
			console.info(
				`[Words EX] ${MODELS[model].label} недоступна этому ключу, ждём ${MODELS[primary].label}`,
			);
			throw cause;
		}
	};

	/** Основная модель, а при её перегрузке — запасная, если она доступна ключу. */
	const sendAny = async (request: LlmRequest, signal?: AbortSignal) => {
		const spare = backup && !unavailable.has(backup) ? backup : undefined;
		if (spare && now() < (overloadedUntil.get(primary) ?? 0))
			return send(spare, request, signal);
		try {
			return await send(primary, request, signal);
		} catch (error) {
			if (!spare || signal?.aborted || failureOf(error).status !== 503)
				throw error;
			overloadedUntil.set(primary, now() + OVERLOAD_PAUSE_MS);
			console.info(
				`[Words EX] ${MODELS[primary].label} перегружена, минуту запросы идут в ${MODELS[spare].label}`,
			);
			return sendBackup(spare, request, error, signal);
		}
	};

	return createLlmTranslator(info, async (request, signal) => {
		const { response, text } = await sendAny(request, signal);
		if (!response) return { ok: false, reason: "пустой поток" };
		onUsage?.(geminiTokens(response.usageMetadata), request.meta);
		const blocked = response.promptFeedback?.blockReason;
		if (blocked)
			return { ok: false, reason: `blockReason ${blocked}`, refusal: true };
		const candidate = response.candidates?.[0];
		const finish: FinishReason | undefined = candidate?.finishReason;
		if (finish !== "STOP")
			return {
				ok: false,
				reason: `finishReason ${finish ?? "нет ответа"}`,
				...(finish && REFUSALS.has(finish) && { refusal: true as const }),
			};
		return { ok: true, text };
	});
}
