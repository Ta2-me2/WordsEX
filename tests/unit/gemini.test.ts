import type {
	GenerateContentParameters,
	GenerateContentResponse,
} from "@google/genai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createGeminiTranslator,
	forgetOverload,
	type GenerateClient,
	geminiInfo,
	geminiTokens,
	isGeminiModel,
	quotaOf,
	retryDelayOf,
} from "../../src/adapters/translators/gemini";
import type { Cue } from "../../src/core/cues";
import type { Prep } from "../../src/core/translation";

// Своё у Gemini; общее с Claude — в `cloud-contract.test.ts`.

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

const ok = (text: string) =>
	({
		candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }],
	}) as unknown as GenerateContentResponse;

/** Поддельный SDK: на всё отвечает `reply`, запросы копит. */
function fakeClient(reply: (params: GenerateContentParameters) => unknown) {
	const calls: GenerateContentParameters[] = [];
	const client: GenerateClient = {
		models: {
			generateContent: async (params) => {
				calls.push(params);
				return reply(params) as GenerateContentResponse;
			},
		},
	};
	return { client, calls };
}

const partsOf = (params: GenerateContentParameters | undefined) =>
	(
		params?.contents as
			| { role: string; parts: { text: string }[] }[]
			| undefined
	)?.[0];

beforeEach(() => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
	forgetOverload();
});

describe("Gemini: запрос", () => {
	it("3.5 Flash-Lite по умолчанию: thinking minimal, JSON Schema, фильтры выключены", async () => {
		const { client, calls } = fakeClient(() => ok('{"items":[]}'));
		await createGeminiTranslator(client).translateBatch([]);
		expect(calls[0]?.model).toBe("gemini-3.5-flash-lite");
		const config = calls[0]?.config;
		expect(config?.thinkingConfig).toEqual({ thinkingLevel: "MINIMAL" });
		expect(config?.responseMimeType).toBe("application/json");
		expect(config?.responseJsonSchema).toMatchObject({ required: ["items"] });
		expect(config?.systemInstruction).toMatch(/^You translate/);
		expect(config?.safetySettings?.length).toBeGreaterThan(0);
		for (const s of config?.safetySettings ?? [])
			expect(s.threshold).toBe("OFF");
	});

	it("2.5 Flash-Lite — мышление выключено бюджетом 0", async () => {
		const { client, calls } = fakeClient(() => ok('{"items":[]}'));
		await createGeminiTranslator(
			client,
			geminiInfo("gemini-2.5-flash-lite"),
		).translateBatch([]);
		expect(calls[0]?.model).toBe("gemini-2.5-flash-lite");
		expect(calls[0]?.config?.thinkingConfig).toEqual({ thinkingBudget: 0 });
	});

	it("подготовка — первой частью, пачка — второй", async () => {
		const { client, calls } = fakeClient((params) => {
			const text = partsOf(params)?.parts.at(-1)?.text ?? "";
			const ids = [...text.matchAll(/^#(\S+)$/gm)].map((m) => m[1]);
			return ok(
				JSON.stringify({
					items: ids.map((id) => ({ id, ru: "да", idioms: [] })),
				}),
			);
		});
		await createGeminiTranslator(client).translateBatch(cuesOf(2), undefined, {
			before: [],
			after: [],
			prep: PREP,
		});
		const content = partsOf(calls[0]);
		expect(content?.role).toBe("user");
		expect(content?.parts).toHaveLength(2);
		expect(content?.parts[0]?.text).toContain("Джоуи");
		expect(content?.parts[1]?.text).toContain("Translate:\n#0");
	});

	it("запрос подготовки — одна часть", async () => {
		const { client, calls } = fakeClient(() => ok(JSON.stringify(PREP)));
		await createGeminiTranslator(client).prepare?.(cuesOf(2));
		expect(partsOf(calls[0])?.parts).toHaveLength(1);
		expect(calls[0]?.config?.responseJsonSchema).toMatchObject({
			required: ["glossary", "characters", "synopsis"],
		});
	});
});

describe("Gemini: ответ", () => {
	it("мысли модели в ответ не входят", async () => {
		const { client } = fakeClient(() => ({
			candidates: [
				{
					content: {
						parts: [
							{ text: "думаю…", thought: true },
							{ text: JSON.stringify(PREP) },
						],
					},
					finishReason: "STOP",
				},
			],
		}));
		expect(await createGeminiTranslator(client).prepare?.(cuesOf(1))).toEqual(
			PREP,
		);
	});

	it("запрос заблокирован целиком (promptFeedback) — отказ", async () => {
		const { client } = fakeClient(() => ({
			promptFeedback: { blockReason: "PROHIBITED_CONTENT" },
		}));
		const out = await createGeminiTranslator(client).translateBatch(cuesOf(3));
		expect(out.failed).toEqual(
			cuesOf(3).map((c) => ({ id: c.id, reason: "refusal" })),
		);
	});

	it.each([
		["PROHIBITED_CONTENT", "refusal"],
		["RECITATION", "refusal"],
		["OTHER", "invalid"],
	])("finishReason %s — %s", async (finishReason, reason) => {
		const { client } = fakeClient(() => ({
			candidates: [{ content: { parts: [] }, finishReason }],
		}));
		const out = await createGeminiTranslator(client).translateBatch(cuesOf(3));
		expect(out.failed?.[0]?.reason).toBe(reason);
	});

	it("нет кандидатов — невалидный ответ", async () => {
		const { client } = fakeClient(() => ({}));
		const out = await createGeminiTranslator(client).translateBatch(cuesOf(3));
		expect(out.failed?.[0]?.reason).toBe("invalid");
	});
});

describe("retryDelayOf", () => {
	const body = (details: unknown[]) =>
		JSON.stringify({ error: { code: 429, details } });

	it.each<[string, string, number | undefined]>([
		[
			"целые секунды",
			body([
				{ "@type": "type.googleapis.com/google.rpc.QuotaFailure" },
				{
					"@type": "type.googleapis.com/google.rpc.RetryInfo",
					retryDelay: "17s",
				},
			]),
			17000,
		],
		["дробные", body([{ retryDelay: "1.5s" }]), 1500],
		["нет RetryInfo", body([]), undefined],
		["не JSON", "quota exceeded", undefined],
		["мусор в поле", body([{ retryDelay: "soon" }]), undefined],
	])("%s", (_, message, ms) => {
		expect(retryDelayOf(message)).toBe(ms);
	});
});

describe("Gemini: перегрузка 3.5", () => {
	const overloaded = () =>
		Object.assign(new Error('{"error":{"code":503,"status":"UNAVAILABLE"}}'), {
			status: 503,
		});

	it("503 у 3.5 — тот же запрос уходит в 2.5, минуту 3.5 не трогаем, потом снова 3.5", async () => {
		let t = 0;
		const { client, calls } = fakeClient((params) => {
			if (params.model === "gemini-3.5-flash-lite" && t === 0)
				throw overloaded();
			return ok(JSON.stringify(PREP));
		});
		const translator = createGeminiTranslator(
			client,
			geminiInfo(),
			undefined,
			() => t,
		);
		expect(await translator.prepare?.(cuesOf(2))).toMatchObject({
			synopsis: PREP.synopsis,
		});
		expect(calls.map((c) => c.model)).toEqual([
			"gemini-3.5-flash-lite",
			"gemini-2.5-flash-lite",
		]);
		// Запасной — со своими настройками мышления.
		expect(calls[1]?.config?.thinkingConfig).toEqual({ thinkingBudget: 0 });
		t = 30_000;
		await translator.prepare?.(cuesOf(2));
		expect(calls[2]?.model).toBe("gemini-2.5-flash-lite");
		t = 61_000;
		await translator.prepare?.(cuesOf(2));
		expect(calls[3]?.model).toBe("gemini-3.5-flash-lite");
	});

	it("2.5 тоже перегружена — 503 уходит наверх, к повторам ядра", async () => {
		const { client, calls } = fakeClient(() => {
			throw overloaded();
		});
		await expect(
			createGeminiTranslator(client).prepare?.(cuesOf(2)),
		).rejects.toMatchObject({ status: 503 });
		expect(calls).toHaveLength(2);
	});

	it("2.5 недоступна ключу (404) — наверх уходит 503 от 3.5, дальше 2.5 не пробуем", async () => {
		const { client, calls } = fakeClient((params) => {
			if (params.model === "gemini-2.5-flash-lite")
				throw Object.assign(new Error("no longer available"), {
					status: 404,
				});
			throw overloaded();
		});
		const translator = createGeminiTranslator(client);
		await expect(translator.prepare?.(cuesOf(2))).rejects.toMatchObject({
			status: 503,
		});
		expect(calls.map((c) => c.model)).toEqual([
			"gemini-3.5-flash-lite",
			"gemini-2.5-flash-lite",
		]);
		await expect(translator.prepare?.(cuesOf(2))).rejects.toMatchObject({
			status: 503,
		});
		expect(calls.map((c) => c.model).slice(2)).toEqual([
			"gemini-3.5-flash-lite",
		]);
	});

	it("у 2.5 запасной нет; другие ошибки 3.5 не переключают", async () => {
		const { client, calls } = fakeClient(() => {
			throw overloaded();
		});
		await expect(
			createGeminiTranslator(
				client,
				geminiInfo("gemini-2.5-flash-lite"),
			).prepare?.(cuesOf(2)),
		).rejects.toMatchObject({ status: 503 });
		expect(calls).toHaveLength(1);
		const bad = fakeClient(() => {
			throw Object.assign(new Error("bad"), { status: 400 });
		});
		await expect(
			createGeminiTranslator(bad.client).prepare?.(cuesOf(2)),
		).rejects.toMatchObject({ status: 400 });
		expect(bad.calls).toHaveLength(1);
	});
});

describe("quotaOf", () => {
	const body = (...ids: string[]) =>
		`got status: 429. ${JSON.stringify({
			error: {
				code: 429,
				details: [
					{
						"@type": "type.googleapis.com/google.rpc.QuotaFailure",
						violations: ids.map((quotaId) => ({ quotaId })),
					},
					{ retryDelay: "17s" },
				],
			},
		})}`;

	it.each<[string, string, "minute" | "day" | undefined]>([
		[
			"минутная",
			body("GenerateRequestsPerMinutePerProjectPerModel-FreeTier"),
			"minute",
		],
		[
			"суточная",
			body("GenerateRequestsPerDayPerProjectPerModel-FreeTier"),
			"day",
		],
		[
			"обе — суточная важнее",
			body(
				"GenerateRequestsPerMinutePerProjectPerModel-FreeTier",
				"GenerateRequestsPerDayPerProjectPerModel-FreeTier",
			),
			"day",
		],
		["нет QuotaFailure", body(), undefined],
		["не JSON", "quota exceeded", undefined],
	])("%s", (_, message, quota) => {
		expect(quotaOf(message)).toBe(quota);
	});
});

describe("geminiTokens", () => {
	it("неявный кэш — чтение, мысли — в выходе", () => {
		expect(
			geminiTokens({
				promptTokenCount: 1000,
				cachedContentTokenCount: 600,
				candidatesTokenCount: 200,
				thoughtsTokenCount: 50,
			}),
		).toEqual({ input: 400, output: 250, cacheRead: 600, cacheWrite: 0 });
	});

	it("без метаданных — нули", () => {
		expect(geminiTokens(undefined)).toEqual({
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
		});
	});
});

describe("geminiInfo", () => {
	it("платный: цена модели, 3 пачки сразу", () => {
		expect(geminiInfo()).toMatchObject({
			provider: "gemini",
			model: "gemini-3.5-flash-lite",
			kind: "cloud",
			label: "Gemini 3.5 Flash-Lite",
			parallel: 3,
			price: { input: 0.3, output: 2.5 },
		});
		expect(geminiInfo("gemini-2.5-flash-lite").price).toMatchObject({
			input: 0.1,
			output: 0.4,
		});
	});

	it("бесплатный тариф: цена 0, одна пачка за раз, подпись", () => {
		const free = geminiInfo("gemini-3.5-flash-lite", true);
		expect(free.parallel).toBe(1);
		expect(free.price).toEqual({
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
		});
		expect(free.label).toBe("Gemini 3.5 Flash-Lite (бесплатно)");
	});

	it("бесплатный тариф: 14 запросов в минуту при лимите 15; платный — без ограничения", () => {
		expect(geminiInfo("gemini-3.5-flash-lite", true).rpm).toBe(14);
		expect(geminiInfo("gemini-2.5-flash-lite", true).rpm).toBe(14);
		expect(geminiInfo().rpm).toBeUndefined();
	});

	it("isGeminiModel — только известные модели", () => {
		expect(isGeminiModel("gemini-2.5-flash-lite")).toBe(true);
		expect(isGeminiModel("gemini-9")).toBe(false);
		expect(isGeminiModel(undefined)).toBe(false);
	});
});
