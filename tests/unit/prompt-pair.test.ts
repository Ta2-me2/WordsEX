import { describe, expect, it } from "vitest";
import { ANTHROPIC_KEY, PROVIDER_KEY } from "../../src/adapters/settings";
import { CLAUDE_INFO } from "../../src/adapters/translators/anthropic";
import { chooseTranslator } from "../../src/adapters/translators/choice";
import { MEANINGS_KEY } from "../../src/core/i18n";
import type { LangCode } from "../../src/core/languages";
import {
	ASR_SYSTEM,
	BATCH_SYSTEM,
	CHAT_SYSTEM,
	DIVIDE_SYSTEM,
	EXPLAIN_SYSTEM,
	LOOKUP_SYSTEM,
	PRACTICE_SYSTEM,
	PREP_SYSTEM,
} from "../../src/core/llm/prompt";
import {
	ASR_SYSTEM_EN,
	BATCH_SYSTEM_EN,
	CHAT_SYSTEM_EN,
	EXPLAIN_SYSTEM_EN,
	LOOKUP_SYSTEM_EN,
	PRACTICE_SYSTEM_EN,
	PREP_SYSTEM_EN,
} from "../../src/core/llm/prompt-en";
import {
	asrSystem,
	batchSystem,
	chatSystem,
	divideSystem,
	explainSystem,
	isTemplatePair,
	lookupSystem,
	PAIR_PROMPT_VERSION,
	practiceSystem,
	prepSystem,
} from "../../src/core/llm/prompt-pair";
import {
	createLlmTranslator,
	type LlmRequest,
} from "../../src/core/llm/translator";
import type { Translator } from "../../src/core/ports";
import {
	pairInfo,
	recordLang,
	type TranslatorInfo,
	translationKey,
} from "../../src/core/translation";

// Я4a: облачный перевод реплик на любой паре — шаблоны промптов, `info` пары и ключ кэша.

const pair = (from: LangCode, to: LangCode) => ({ from, to });
const all = (from: LangCode, to: LangCode) =>
	[prepSystem, batchSystem, asrSystem, divideSystem].map((f) =>
		f(pair(from, to)),
	);

describe("шаблоны промптов", () => {
	it("de → ru: языки по-английски, не английский оригинал", () => {
		for (const system of all("de", "ru")) {
			expect(system).toContain("German");
			expect(system).toContain("Russian");
			expect(system).not.toContain("English");
		}
		expect(batchSystem(pair("de", "ru"))).toMatch(
			/Russian only\. Never leave German words/,
		);
	});

	it("правило рода — у языков значений, где от него меняются слова", () => {
		const gender = /Pick the gender of/;
		for (const to of ["ru", "fr", "es", "uk", "he"] as const) {
			expect(batchSystem(pair("de", to))).toMatch(gender);
			expect(asrSystem(pair("de", to))).toMatch(gender);
		}
		for (const to of ["de", "en", "ja", "fi"] as const)
			expect(batchSystem(pair("fr", to))).not.toMatch(gender);
	});

	it("латиница только в именах — если язык значений пишется не латиницей", () => {
		expect(batchSystem(pair("de", "ru"))).toMatch(/Latin script is allowed/);
		expect(batchSystem(pair("es", "en"))).not.toMatch(/Latin script/);
		expect(batchSystem(pair("fr", "de"))).not.toMatch(/Latin script/);
	});

	it("es → en: перевод на английский, а не пересказ", () => {
		const system = batchSystem(pair("es", "en"));
		expect(system).toContain("You translate Spanish subtitles");
		expect(system).toMatch(/"ru" is the English translation/);
		expect(system).not.toContain("simple");
	});

	it("X → X — пересказ простым языком, без перевода", () => {
		for (const system of all("ru", "ru")) {
			expect(system).toContain("Russian");
			expect(system).toMatch(/simpl/);
		}
		expect(batchSystem(pair("ru", "ru"))).toContain("simple Russian");
		expect(batchSystem(pair("ru", "ru"))).toContain(
			"Never translate into another language",
		);
	});

	it("значение идиомы — на языке значений; контекст не переводить", () => {
		expect(batchSystem(pair("de", "ru"))).toMatch(
			/"meaning" — a short explanation in Russian/,
		);
		expect(asrSystem(pair("es", "en"))).toMatch(
			/"meaning" — a short explanation in English/,
		);
		expect(batchSystem(pair("de", "ru"))).toMatch(
			/never translate or return them/,
		);
		expect(batchSystem(pair("de", "ru"))).toMatch(/Never soften, censor/);
		expect(batchSystem(pair("de", "ru"))).toMatch(
			/Never merge the lines of a dialogue/,
		);
	});

	it("метки, по которым поддельный API в E2E узнаёт запрос", () => {
		expect(prepSystem(pair("de", "ru"))).toMatch(/^You prepare/);
		expect(prepSystem(pair("ru", "ru"))).toMatch(/^You prepare/);
		expect(asrSystem(pair("de", "ru"))).toContain("automatic captions");
		expect(asrSystem(pair("ru", "ru"))).toContain("automatic captions");
	});

	it("шаблоном идёт всё, кроме en → ru и en → en", () => {
		expect(isTemplatePair(pair("en", "ru"))).toBe(false);
		expect(isTemplatePair(pair("en", "en"))).toBe(false);
		expect(isTemplatePair(pair("de", "ru"))).toBe(true);
		expect(isTemplatePair(pair("en", "de"))).toBe(true);
		expect(isTemplatePair(pair("ru", "ru"))).toBe(true);
	});
});

describe("шаблоны слоя 2 и чатов (Я4b)", () => {
	const scene = (from: LangCode, to: LangCode) =>
		[lookupSystem, explainSystem, chatSystem, practiceSystem].map((f) =>
			f(pair(from, to)),
		);

	it("de → ru: говорит по-русски о немецкой реплике", () => {
		for (const system of scene("de", "ru")) {
			expect(system).toContain("German");
			expect(system).toContain("Russian");
			expect(system).not.toContain("English");
		}
		expect(lookupSystem(pair("de", "ru"))).toMatch(
			/the Russian translation of that headword/,
		);
		expect(explainSystem(pair("de", "ru"))).toMatch(/Explain in Russian,/);
		expect(chatSystem(pair("de", "ru"))).toMatch(/Answer in Russian,/);
		expect(practiceSystem(pair("de", "ru"))).toMatch(
			/If a listed word is not German/,
		);
	});

	it("лемма — как в словаре языка дорожки: заглавные немецких существительных не теряются", () => {
		expect(lookupSystem(pair("de", "ru"))).toMatch(
			/the way a German dictionary does: lowercase, except for names and words German always capitalises/,
		);
		expect(lookupSystem(pair("de", "ru"))).not.toMatch(/do for doing/);
	});

	it("en → de: английские примеры остаются, ответы — по-немецки", () => {
		expect(lookupSystem(pair("en", "de"))).toMatch(/do for doing/);
		expect(lookupSystem(pair("en", "de"))).toMatch(/the German translation/);
		expect(explainSystem(pair("en", "de"))).toMatch(/'er for "her"/);
		expect(explainSystem(pair("en", "de"))).toMatch(/Explain in German,/);
		expect(chatSystem(pair("en", "de"))).toMatch(/English words you explain/);
	});

	it("X → X — простым языком, без перевода", () => {
		expect(lookupSystem(pair("de", "de"))).toMatch(
			/at most 8 simple German words/,
		);
		expect(explainSystem(pair("de", "de"))).toMatch(/Explain in simple German/);
		expect(chatSystem(pair("de", "de"))).toMatch(
			/still answer in simple German/,
		);
		expect(practiceSystem(pair("de", "de"))).toMatch(
			/You help a German learner/,
		);
	});

	it("метка, по которой поддельный API узнаёт значение в сцене", () => {
		for (const p of [pair("de", "ru"), pair("en", "de"), pair("ja", "ja")])
			expect(lookupSystem(p)).toContain('Return "lemma"');
	});
});

describe("info пары и ключ кэша", () => {
	const base = CLAUDE_INFO;

	it("en → ru — тот же `info`, en → en — с `lang: en`, как в 27h", () => {
		expect(pairInfo(base, pair("en", "ru"))).toEqual(base);
		expect(pairInfo(base, pair("en", "en"))).toEqual({ ...base, lang: "en" });
		// Прежний `lang` выбора не мешает: пара решает заново.
		expect(pairInfo({ ...base, lang: "en" }, pair("en", "ru"))).toEqual(base);
	});

	it("другие пары — язык дорожки, язык значений и своя версия промпта", () => {
		expect(pairInfo(base, pair("de", "ru"))).toEqual({
			...base,
			from: "de",
			lang: "ru",
			promptVersion: PAIR_PROMPT_VERSION,
		});
	});

	it("ключи: en → ru прежний, у пар по шаблону — хвост языка значений всегда", () => {
		const track = "youtube:abc:en.human";
		expect(translationKey(track, pairInfo(base, pair("en", "ru")))).toBe(
			translationKey(track, base),
		);
		expect(
			translationKey("youtube:abc:de.human", pairInfo(base, pair("de", "ru"))),
		).toBe(`youtube:abc:de.human:anthropic:${base.model}:1:ru`);
		expect(
			translationKey("youtube:abc:es.human", pairInfo(base, pair("es", "en"))),
		).toMatch(/:1:en$/);
	});

	it("язык значений записи — по хвосту ключа", () => {
		const key = (info: TranslatorInfo) => ({ key: translationKey("t", info) });
		expect(recordLang(key(base))).toBe("ru");
		expect(recordLang(key({ ...base, lang: "en" }))).toBe("en");
		expect(recordLang(key(pairInfo(base, pair("de", "ru"))))).toBe("ru");
		expect(recordLang(key(pairInfo(base, pair("en", "de"))))).toBe("de");
		// Custom API: адрес с портом в модели — не язык.
		expect(recordLang({ key: "t:custom:m@localhost:11434/v1:1" })).toBe("ru");
	});
});

describe("промпты переводчика по паре", () => {
	const sent: LlmRequest[] = [];
	const make = (info: TranslatorInfo) =>
		createLlmTranslator(info, async (req) => {
			sent.push(req);
			return { ok: true, text: '{"items":[]}' };
		});
	const cue = { id: "1", startMs: 0, endMs: 1, text: "Was ist das?" };
	const asr = {
		id: "0-2",
		startMs: 0,
		endMs: 1,
		text: "was ist das",
	};

	const systems = async (info: TranslatorInfo) => {
		sent.length = 0;
		const t = make(info);
		await t.prepare?.([cue]).catch(() => {});
		await t.translateBatch([cue]);
		await t.translateBatch([asr]);
		await t
			.lookup?.({ cue, before: [], after: [], term: "das" })
			.catch(() => {});
		// Невалидный ответ повторяется и делит пачку: промпты — по первому появлению.
		return [...new Set(sent.map((r) => r.system))];
	};

	it("en → ru и en → en — проверенные промпты побайтно", async () => {
		const ru = await systems(pairInfo(CLAUDE_INFO, pair("en", "ru")));
		expect(ru.slice(0, 3)).toEqual([PREP_SYSTEM, BATCH_SYSTEM, ASR_SYSTEM]);
		const en = await systems(pairInfo(CLAUDE_INFO, pair("en", "en")));
		expect(en.slice(0, 3)).toEqual([
			PREP_SYSTEM_EN,
			BATCH_SYSTEM_EN,
			ASR_SYSTEM_EN,
		]);
	});

	it("de → ru — шаблоны пары, и у реплик, и у значения в сцене (Я4b)", async () => {
		const de = await systems(pairInfo(CLAUDE_INFO, pair("de", "ru")));
		const p = pair("de", "ru");
		expect(de).toEqual([
			prepSystem(p),
			batchSystem(p),
			asrSystem(p),
			lookupSystem(p),
		]);
		expect(divideSystem(p)).not.toBe(DIVIDE_SYSTEM);
	});

	it("слой 2 и чаты: en → ru и en → en — прежние строки, другие пары — шаблоны", async () => {
		const scene = async (info: TranslatorInfo) => {
			sent.length = 0;
			const t = make(info);
			const req = { cue, before: [], after: [], term: "das" };
			await t.lookup?.(req).catch(() => {});
			await t.explain?.(req).catch(() => {});
			await t.chat?.({ ...req, turns: [] }).catch(() => {});
			await t.chat?.({ ...req, turns: [], dictation: "x" }).catch(() => {});
			return sent.map((r) => r.system);
		};
		expect(await scene(pairInfo(CLAUDE_INFO, pair("en", "ru")))).toEqual([
			LOOKUP_SYSTEM,
			EXPLAIN_SYSTEM,
			CHAT_SYSTEM,
			PRACTICE_SYSTEM,
		]);
		expect(await scene(pairInfo(CLAUDE_INFO, pair("en", "en")))).toEqual([
			LOOKUP_SYSTEM_EN,
			EXPLAIN_SYSTEM_EN,
			CHAT_SYSTEM_EN,
			PRACTICE_SYSTEM_EN,
		]);
		for (const p of [pair("de", "ru"), pair("en", "de"), pair("de", "de")])
			expect(await scene(pairInfo(CLAUDE_INFO, p))).toEqual([
				lookupSystem(p),
				explainSystem(p),
				chatSystem(p),
				practiceSystem(p),
			]);
	});
});

describe("выбор облачного по паре", () => {
	const cloud = (info: TranslatorInfo): Translator => ({
		info,
		translateBatch: async () => ({ items: [] }),
	});
	const claude = (meanings?: string) =>
		chooseTranslator(
			{
				[PROVIDER_KEY]: "anthropic",
				[ANTHROPIC_KEY]: "k",
				...(meanings && { [MEANINGS_KEY]: meanings }),
			},
			cloud,
		);

	it("`forLang` — переводчик пары дорожки, `translator` — с английского", () => {
		const choice = claude();
		if (choice.kind !== "cloud") throw new Error(choice.kind);
		expect(choice.translator.info).toEqual(CLAUDE_INFO);
		expect(choice.forLang?.("en").info).toEqual(CLAUDE_INFO);
		expect(choice.forLang?.("de").info).toEqual({
			...CLAUDE_INFO,
			from: "de",
			lang: "ru",
			promptVersion: PAIR_PROMPT_VERSION,
		});
	});

	it("значения по-английски: с английского — `lang: en`, как раньше; es → en — шаблон", () => {
		const choice = claude("en");
		if (choice.kind !== "cloud") throw new Error(choice.kind);
		expect(choice.translator.info).toEqual({ ...CLAUDE_INFO, lang: "en" });
		expect(choice.forLang?.("es").info).toMatchObject({
			from: "es",
			lang: "en",
		});
	});
});
