import { browser } from "#imports";
import type { SettingsStore } from "../core/display";
import type { PowerStore } from "../core/power-state";

/**
 * Ключ Anthropic (SPEC §5): не шифруется. Запросы с ним делает только фон; контент-скрипт
 * смотрит лишь, есть ли ключ (его мир изолирован от страницы).
 */
export const ANTHROPIC_KEY = "words-ex:anthropic-key";

/** Ключ Gemini (SPEC §5): как ключ Anthropic — не шифруется, запросы с ним делает только фон. */
export const GEMINI_KEY = "words-ex:gemini-key";

/** Модель Gemini (F14): нет значения — 3.5 Flash-Lite. */
export const GEMINI_MODEL_KEY = "words-ex:gemini-model";

/**
 * Ключ бесплатного тарифа Gemini (F14): цена 0, без вопроса о цене, одна пачка за раз.
 * Нет значения — бесплатный (этап 12): рекомендуемый путь — бесплатный ключ из AI Studio.
 */
export const GEMINI_FREE_KEY = "words-ex:gemini-free";

/**
 * Custom API (27i): адрес сервера с протоколом OpenAI, как его ввёл человек. Нормализует его
 * `normalizeBase` (`adapters/translators/openai.ts`).
 */
export const CUSTOM_URL_KEY = "words-ex:custom-url";

/** Custom API (27i): модель на сервере, как её зовёт сервер. */
export const CUSTOM_MODEL_KEY = "words-ex:custom-model";

/**
 * Ключ Custom API (27i): как ключ Anthropic — не шифруется, запросы с ним делает только фон,
 * и только на адрес из настроек. Серверу на этом Mac ключ не нужен.
 */
export const CUSTOM_KEY = "words-ex:custom-key";

/** Провайдер перевода (F12, F14): Chrome без ключа, Claude, Gemini или свой сервер по API. */
export const PROVIDER_KEY = "words-ex:provider";

export type Provider = "chrome" | "anthropic" | "gemini" | "custom";

export const DEFAULT_PROVIDER: Provider = "chrome";

/**
 * Рекомендуемый облачный провайдер (этап 12, слепое сравнение 27.10.2026): по качеству вровень
 * с Claude, на бесплатном тарифе $0, ключ — без карты. Без ключа по умолчанию остаётся Chrome.
 */
export const RECOMMENDED_PROVIDER: Provider = "gemini";

/** Тариф Gemini по настройке: бесплатный, пока галочку не сняли явно. */
export const isGeminiFree = (v: unknown) => v !== false;

/**
 * Спрашивать перед платным переводом новой серии (F4 «Подтверждение», F12).
 * `false` — «сразу»; нет значения — спрашивать.
 */
export const PAID_CONFIRM_KEY = "words-ex:paid-confirm";

/**
 * Предлагать запись аудио в конце серии (27j): плашка «Save audio to Words?». Нет значения —
 * предлагать.
 */
export const AUDIO_PROMPT_KEY = "words-ex:audio-prompt";

/** Просьба оценить (этап 37c): разные видео с готовым переводом и ответ человека. */
export const RATE_KEY = "words-ex:rate";

export const isAudioPrompt = (v: unknown) => v !== false;

export const isProvider = (v: unknown): v is Provider =>
	v === "chrome" || v === "anthropic" || v === "gemini" || v === "custom";

/** Настройки в `chrome.storage.local` (SPEC §5): общие для всех вкладок и сайтов. */
export const extensionSettings = (): SettingsStore => ({
	get: async (key) => (await browser.storage.local.get(key))[key],
	set: (key, value) => browser.storage.local.set({ [key]: value }),
});

/** Фон записал изменение в `words`: вкладки и панель перечитывают слова. */
export const WORDS_AT_KEY = "words-ex:words-at";

/** Импорт из Words (F10): сводка последнего импорта; запись — сигнал вкладкам перечитать леммы. */
export const KNOWN_KEY = "words-ex:known";

/** Мост к Words (М3): состояние последней проверки (`BridgeLink`), читает панель. */
export const BRIDGE_KEY = "words-ex:bridge";

/** Фон записал изменение в `peeks`: панель перечитывает дневник. */
export const PEEKS_AT_KEY = "words-ex:peeks-at";

/** Изменения настроек с этими ключами: вкладка подхватывает их на лету. Возвращает отписку. */
export function onSettingsChange(keys: string[], cb: () => void) {
	const listener = (changes: Record<string, unknown>) => {
		if (keys.some((key) => key in changes)) cb();
	};
	browser.storage.local.onChanged.addListener(listener);
	return () => browser.storage.local.onChanged.removeListener(listener);
}

/** Вкл/выкл и последний режим (F2, этап 3c): общие для всех вкладок, навсегда. */
export const POWER_KEY = "words-ex:power";

/** Общее состояние вкл/выкл в `chrome.storage.local`; другие вкладки видят его изменения. */
export const powerStore = (): PowerStore => ({
	load: async () => (await browser.storage.local.get(POWER_KEY))[POWER_KEY],
	save: (power) => browser.storage.local.set({ [POWER_KEY]: power }),
	onChange(cb) {
		browser.storage.local.onChanged.addListener((changes) => {
			if (POWER_KEY in changes) cb(changes[POWER_KEY]?.newValue);
		});
	},
});
