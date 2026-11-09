import { type ReadonlySignal, signal } from "@preact/signals";
import { browser } from "#imports";
import { MEANINGS_KEY, meaningsOf } from "../../core/i18n";
import type { Translator } from "../../core/ports";
import type { TranslatorChoice } from "../../core/translate-runner";
import type { TranslatorInfo } from "../../core/translation";
import {
	ANTHROPIC_KEY,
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

/** Настройки, от которых зависит переводчик: их читает и на их смену подписывается вкладка. */
export const TRANSLATOR_SETTINGS = [
	PROVIDER_KEY,
	ANTHROPIC_KEY,
	GEMINI_KEY,
	GEMINI_MODEL_KEY,
	GEMINI_FREE_KEY,
	PAID_CONFIRM_KEY,
	MEANINGS_KEY,
];

/**
 * Переводчик по настройкам: Chrome — по умолчанию; облачный без ключа — «нужен ключ».
 * Перед платным переводом спрашиваем, пока настройка не выключена явно; бесплатный тариф
 * Gemini не спрашивает — платить не за что.
 *
 * Значения по-английски (27h) Chrome не даст — он переводит только en→ru: тогда «нужен ключ»
 * рекомендуемого Gemini, без тихого перехода на облако, которое не выбирали.
 */
export function chooseTranslator(
	values: Record<string, unknown>,
	cloud: (info: TranslatorInfo) => Translator,
): TranslatorChoice {
	const ask = values[PAID_CONFIRM_KEY] !== false;
	const provider = values[PROVIDER_KEY];
	const english = meaningsOf(values[MEANINGS_KEY]) === "en";
	const lang = english ? ({ lang: "en" } as const) : {};
	if (provider === "anthropic")
		return withKey(
			values[ANTHROPIC_KEY],
			{ ...CLAUDE_INFO, ...lang },
			ask,
			cloud,
		);
	if (provider === "gemini") {
		const model = values[GEMINI_MODEL_KEY];
		const free = isGeminiFree(values[GEMINI_FREE_KEY]);
		const info = geminiInfo(
			isGeminiModel(model) ? model : DEFAULT_GEMINI_MODEL,
			free,
		);
		return withKey(
			values[GEMINI_KEY],
			{ ...info, ...lang },
			ask && !free,
			cloud,
		);
	}
	if (english) return { kind: "needs-key", vendor: "Gemini" };
	return { kind: "pack" };
}

function withKey(
	key: unknown,
	info: TranslatorInfo,
	confirm: boolean,
	cloud: (info: TranslatorInfo) => Translator,
): TranslatorChoice {
	if (typeof key !== "string" || !key.trim())
		return { kind: "needs-key", ...(info.vendor && { vendor: info.vendor }) };
	return { kind: "cloud", translator: cloud(info), confirm };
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

/** Облачный переводчик по настройкам — для слоя 2 попапа (F5, F13); Chrome и без ключа — `null`. */
export function cloudOf(
	choice: ReadonlySignal<TranslatorChoice>,
): Translator | null {
	const current = choice.peek();
	return current.kind === "cloud" ? current.translator : null;
}
