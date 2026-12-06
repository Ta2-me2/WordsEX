import { describe, expect, it } from "vitest";
import {
	ANTHROPIC_KEY,
	CUSTOM_KEY,
	CUSTOM_MODEL_KEY,
	CUSTOM_URL_KEY,
	DEFAULT_PROVIDER,
	GEMINI_FREE_KEY,
	GEMINI_KEY,
	GEMINI_MODEL_KEY,
	PAID_CONFIRM_KEY,
	PROVIDER_KEY,
	RECOMMENDED_PROVIDER,
} from "../../src/adapters/settings";
import { CLAUDE_INFO } from "../../src/adapters/translators/anthropic";
import { chooseTranslator } from "../../src/adapters/translators/choice";
import { geminiInfo } from "../../src/adapters/translators/gemini";
import { customInfo } from "../../src/adapters/translators/openai";
import { MEANINGS_KEY } from "../../src/core/i18n";
import { PAIR_PROMPT_VERSION } from "../../src/core/llm/prompt-pair";
import type { Translator } from "../../src/core/ports";
import type { TranslatorInfo } from "../../src/core/translation";

// Облачный переводчик — заглушка с тем `info`, что выбрали настройки.
const cloud = (info: TranslatorInfo): Translator => ({
	info,
	translateBatch: async () => ({ items: [] }),
});

const choose = (values: Record<string, unknown>) =>
	chooseTranslator(values, cloud);

const infoOf = (values: Record<string, unknown>) => {
	const choice = choose(values);
	return choice.kind === "cloud" ? choice.translator.info : null;
};

const PACK_RU = { kind: "pack", to: "ru" };

describe("chooseTranslator", () => {
	// Я3: пару Chrome решает runner по языку дорожки — немецкий ролик Chrome переводит и на английский.
	it("Chrome несёт язык значений; значения по-английски — тоже Chrome, а не «нужен ключ»", () => {
		expect(choose({ [MEANINGS_KEY]: "en" })).toEqual({
			kind: "pack",
			to: "en",
		});
		expect(choose({ [MEANINGS_KEY]: "ru" })).toEqual(PACK_RU);
		// Я4a-2: любой из 31 — Chrome переводит на него.
		expect(choose({ [MEANINGS_KEY]: "de" })).toEqual({
			kind: "pack",
			to: "de",
		});
	});

	it("облачный со значениями по-немецки — с английского шаблоном en → de (Я4a-2)", () => {
		expect(
			infoOf({
				[PROVIDER_KEY]: "anthropic",
				[ANTHROPIC_KEY]: "k",
				[MEANINGS_KEY]: "de",
			}),
		).toEqual({
			...CLAUDE_INFO,
			from: "en",
			lang: "de",
			promptVersion: PAIR_PROMPT_VERSION,
		});
	});

	it("облачный со значениями по-английски — `lang: en` в info, как в 27h", () => {
		expect(
			infoOf({
				[PROVIDER_KEY]: "anthropic",
				[ANTHROPIC_KEY]: "k",
				[MEANINGS_KEY]: "en",
			}),
		).toEqual({ ...CLAUDE_INFO, lang: "en" });
	});

	it("по умолчанию и с мусором в настройке — Chrome", () => {
		expect(choose({ [ANTHROPIC_KEY]: "sk-ant-x" })).toEqual(PACK_RU);
		expect(choose({ [PROVIDER_KEY]: "openai", [ANTHROPIC_KEY]: "k" })).toEqual(
			PACK_RU,
		);
		expect(choose({ [PROVIDER_KEY]: "chrome", [GEMINI_KEY]: "k" })).toEqual(
			PACK_RU,
		);
	});

	it("облачный без ключа или с пустым — «нужен ключ» своего провайдера", () => {
		expect(choose({ [PROVIDER_KEY]: "anthropic" })).toEqual({
			kind: "needs-key",
			vendor: "Anthropic",
		});
		expect(
			choose({ [PROVIDER_KEY]: "anthropic", [ANTHROPIC_KEY]: "  " }),
		).toEqual({ kind: "needs-key", vendor: "Anthropic" });
		// Ключ другого провайдера не подходит.
		expect(choose({ [PROVIDER_KEY]: "gemini", [ANTHROPIC_KEY]: "k" })).toEqual({
			kind: "needs-key",
			vendor: "Gemini",
		});
	});

	it("Claude с ключом — облачный переводчик, по умолчанию спрашиваем о цене", () => {
		const values = { [PROVIDER_KEY]: "anthropic", [ANTHROPIC_KEY]: "k" };
		expect(choose(values)).toMatchObject({ kind: "cloud", confirm: true });
		expect(infoOf(values)).toEqual(CLAUDE_INFO);
		expect(choose({ ...values, [PAID_CONFIRM_KEY]: "мусор" })).toMatchObject({
			confirm: true,
		});
	});

	it("«сразу» — только явное false", () => {
		expect(
			choose({
				[PROVIDER_KEY]: "anthropic",
				[ANTHROPIC_KEY]: "k",
				[PAID_CONFIRM_KEY]: false,
			}),
		).toMatchObject({ kind: "cloud", confirm: false });
	});

	it("Gemini: модель по умолчанию — 3.5 Flash-Lite, мусор — тоже она", () => {
		const values = { [PROVIDER_KEY]: "gemini", [GEMINI_KEY]: "AIza" };
		expect(infoOf(values)).toEqual(geminiInfo("gemini-3.5-flash-lite", true));
		expect(infoOf({ ...values, [GEMINI_MODEL_KEY]: "gemini-9" })).toEqual(
			geminiInfo("gemini-3.5-flash-lite", true),
		);
		expect(
			infoOf({ ...values, [GEMINI_MODEL_KEY]: "gemini-2.5-flash-lite" }),
		).toEqual(geminiInfo("gemini-2.5-flash-lite", true));
	});

	it("Gemini платный спрашивает о цене, бесплатный — нет даже с галочкой", () => {
		const values = {
			[PROVIDER_KEY]: "gemini",
			[GEMINI_KEY]: "AIza",
			[GEMINI_FREE_KEY]: false,
		};
		expect(choose(values)).toMatchObject({ confirm: true });
		expect(infoOf(values)).toEqual(geminiInfo("gemini-3.5-flash-lite", false));
		const free = choose({ ...values, [GEMINI_FREE_KEY]: true });
		expect(free).toMatchObject({ kind: "cloud", confirm: false });
		expect(infoOf({ ...values, [GEMINI_FREE_KEY]: true })).toEqual(
			geminiInfo("gemini-3.5-flash-lite", true),
		);
	});

	it("тариф Gemini по умолчанию бесплатный (этап 12): платный — только явное false", () => {
		const values = { [PROVIDER_KEY]: "gemini", [GEMINI_KEY]: "AIza" };
		expect(choose(values)).toMatchObject({ kind: "cloud", confirm: false });
		expect(infoOf(values)).toEqual(geminiInfo("gemini-3.5-flash-lite", true));
		expect(infoOf({ ...values, [GEMINI_FREE_KEY]: "мусор" })).toEqual(
			geminiInfo("gemini-3.5-flash-lite", true),
		);
	});

	it("без настроек — Chrome без ключа, рекомендуемый Gemini сам не включается", () => {
		expect(choose({})).toEqual(PACK_RU);
		expect(RECOMMENDED_PROVIDER).toBe("gemini");
		expect(DEFAULT_PROVIDER).toBe("chrome");
	});

	describe("Custom API (27i)", () => {
		const custom = {
			[PROVIDER_KEY]: "custom",
			[CUSTOM_URL_KEY]: "https://api.openai.com/v1/",
			[CUSTOM_MODEL_KEY]: " gpt-5-mini ",
		};

		it("без адреса или модели — «настройте Custom API»", () => {
			const setup = { kind: "needs-key", vendor: "Custom API", setup: true };
			expect(choose({ [PROVIDER_KEY]: "custom" })).toEqual(setup);
			expect(choose({ ...custom, [CUSTOM_MODEL_KEY]: " " })).toEqual(setup);
			expect(
				choose({ ...custom, [CUSTOM_URL_KEY]: "http://example.com/v1" }),
			).toEqual(setup);
		});

		it("облачный адрес без ключа — «нужен ключ» этого сервиса", () => {
			expect(choose(custom)).toEqual({ kind: "needs-key", vendor: "OpenAI" });
		});

		it("сервер на этом Mac — без ключа", () => {
			expect(
				choose({ ...custom, [CUSTOM_URL_KEY]: "http://localhost:11434/v1" }),
			).toMatchObject({ kind: "cloud" });
		});

		it("с ключом — облачный, спрашивает перед переводом; адрес нормализован", () => {
			const values = { ...custom, [CUSTOM_KEY]: "sk-x" };
			expect(choose(values)).toMatchObject({ kind: "cloud", confirm: true });
			expect(infoOf(values)).toEqual(
				customInfo("https://api.openai.com/v1", "gpt-5-mini"),
			);
			expect(choose({ ...values, [PAID_CONFIRM_KEY]: false })).toMatchObject({
				confirm: false,
			});
		});
	});
});
