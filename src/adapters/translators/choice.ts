import { type ReadonlySignal, signal } from "@preact/signals";
import { browser } from "#imports";
import { MEANINGS_KEY, meaningsOf } from "../../core/i18n";
import type { LangCode } from "../../core/languages";
import type { Translator } from "../../core/ports";
import type { TranslatorChoice } from "../../core/translate-runner";
import { pairInfo, type TranslatorInfo } from "../../core/translation";
import {
	ANTHROPIC_KEY,
	CUSTOM_KEY,
	CUSTOM_MODEL_KEY,
	CUSTOM_URL_KEY,
	GEMINI_FREE_KEY,
	GEMINI_KEY,
	GEMINI_MODEL_KEY,
	isGeminiFree,
	onSettingsChange,
	PAID_CONFIRM_KEY,
	PROVIDER_KEY,
} from "../settings";
import { CLAUDE_INFO } from "./anthropic";
import { createCloudTranslator, LLM_PORT } from "./cloud";
import { DEFAULT_GEMINI_MODEL, geminiInfo, isGeminiModel } from "./gemini";
import { customInfo, isThisMac, normalizeBase } from "./openai";

/** Настройки, от которых зависит переводчик: их читает и на их смену подписывается вкладка. */
export const TRANSLATOR_SETTINGS = [
	PROVIDER_KEY,
	ANTHROPIC_KEY,
	GEMINI_KEY,
	GEMINI_MODEL_KEY,
	GEMINI_FREE_KEY,
	CUSTOM_URL_KEY,
	CUSTOM_MODEL_KEY,
	CUSTOM_KEY,
	PAID_CONFIRM_KEY,
	MEANINGS_KEY,
];

/**
 * Переводчик по настройкам: Chrome — по умолчанию; облачный без ключа — «нужен ключ».
 * Перед платным переводом спрашиваем, пока настройка не выключена явно; бесплатный тариф
 * Gemini не спрашивает — платить не за что.
 *
 * Chrome переводит пару «язык дорожки → язык значений» (Я3): `to` — язык значений. Пару, которую
 * Chrome не переводит (`en → en`, ka, kk), решает runner — он знает язык дорожки: «нужен ключ»
 * рекомендуемого Gemini, без тихого перехода на облако, которое не выбирали.
 *
 * Облачный тоже переводит пару (Я4a): `forLang(язык дорожки)` — переводчик этой пары, `translator` —
 * пары с английского (слой 2 попапа).
 */
export function chooseTranslator(
	values: Record<string, unknown>,
	cloud: (info: TranslatorInfo) => Translator,
): TranslatorChoice {
	const ask = values[PAID_CONFIRM_KEY] !== false;
	const provider = values[PROVIDER_KEY];
	const meanings = meaningsOf(values[MEANINGS_KEY]);
	const paired = pairedCloud(meanings, cloud);
	if (provider === "anthropic")
		return withKey(values[ANTHROPIC_KEY], CLAUDE_INFO, ask, paired);
	if (provider === "gemini") {
		const model = values[GEMINI_MODEL_KEY];
		const free = isGeminiFree(values[GEMINI_FREE_KEY]);
		const info = geminiInfo(
			isGeminiModel(model) ? model : DEFAULT_GEMINI_MODEL,
			free,
		);
		return withKey(values[GEMINI_KEY], info, ask && !free, paired);
	}
	if (provider === "custom") return chooseCustom(values, ask, paired);
	return { kind: "pack", to: meanings };
}

/** Облачный выбор по `info` провайдера: переводчики пар «язык дорожки → `meanings`». */
type Paired = (
	info: TranslatorInfo,
	confirm: boolean,
) => Extract<TranslatorChoice, { kind: "cloud" }>;

function pairedCloud(
	meanings: LangCode,
	cloud: (info: TranslatorInfo) => Translator,
): Paired {
	return (info, confirm) => ({
		kind: "cloud",
		translator: cloud(pairInfo(info, { from: "en", to: meanings })),
		forLang: (from) => cloud(pairInfo(info, { from, to: meanings })),
		confirm,
	});
}

/**
 * Custom API (27i): без адреса или модели — «настройте Custom API»; ключ нужен всем, кроме
 * сервера на этом Mac (как `needsKey` в Words). Цену расширение не знает — спрашивает всегда,
 * пока вопрос не выключен (DECISIONS п. 240).
 */
function chooseCustom(
	values: Record<string, unknown>,
	ask: boolean,
	paired: Paired,
): TranslatorChoice {
	const url = values[CUSTOM_URL_KEY];
	const m = values[CUSTOM_MODEL_KEY];
	const base = typeof url === "string" ? normalizeBase(url) : null;
	const model = typeof m === "string" ? m.trim() : "";
	if (!base || !model)
		return { kind: "needs-key", vendor: "Custom API", setup: true };
	const info = customInfo(base, model);
	const key = values[CUSTOM_KEY];
	if (!isThisMac(base) && !(typeof key === "string" && key.trim()))
		return { kind: "needs-key", ...(info.vendor && { vendor: info.vendor }) };
	return paired(info, ask);
}

function withKey(
	key: unknown,
	info: TranslatorInfo,
	confirm: boolean,
	paired: Paired,
): TranslatorChoice {
	if (typeof key !== "string" || !key.trim())
		return { kind: "needs-key", ...(info.vendor && { vendor: info.vendor }) };
	return paired(info, confirm);
}

/**
 * В контент-скрипте: выбор переводчика из `chrome.storage.local`, на лету при смене настроек.
 * Пока настройки не прочитаны — `loading`: не начинать перевод не тем переводчиком.
 */
export function loadTranslatorChoice(): ReadonlySignal<TranslatorChoice> {
	const choice = signal<TranslatorChoice>({ kind: "loading" });
	// Прокси — один на `info`: тот же переводчик при перечитывании настроек не перезапускает перевод.
	const proxies = new Map<string, Translator>();
	const cloud = (info: TranslatorInfo) => {
		const id = JSON.stringify(info);
		let proxy = proxies.get(id);
		if (!proxy) {
			proxy = createCloudTranslator(info, () =>
				browser.runtime.connect({ name: LLM_PORT }),
			);
			proxies.set(id, proxy);
		}
		return proxy;
	};
	const read = () =>
		browser.storage.local.get(TRANSLATOR_SETTINGS).then(
			(values) => {
				choice.value = chooseTranslator(values, cloud);
			},
			(error: unknown) => {
				console.warn("[Words EX] настройки перевода не прочитались", error);
				choice.value = { kind: "pack" };
			},
		);
	onSettingsChange(TRANSLATOR_SETTINGS, () => void read());
	void read();
	return choice;
}

/**
 * Облачный переводчик пары «язык реплики → язык значений» по настройкам — для слоя 2 попапа и
 * чатов (F5, F13, Я4b); Chrome и без ключа — `null`. Читает `value`: в `computed` попапа следит
 * за ключом.
 */
export function cloudOf(
	choice: ReadonlySignal<TranslatorChoice>,
	from: LangCode = "en",
): Translator | null {
	const current = choice.value;
	if (current.kind !== "cloud") return null;
	return current.forLang?.(from) ?? current.translator;
}
