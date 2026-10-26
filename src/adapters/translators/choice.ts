import { type ReadonlySignal, signal } from "@preact/signals";
import { browser } from "#imports";
import type { Translator } from "../../core/ports";
import type { TranslatorChoice } from "../../core/translate-runner";
import {
	ANTHROPIC_KEY,
	isProvider,
	onSettingsChange,
	PROVIDER_KEY,
} from "../settings";
import { CLAUDE_INFO } from "./anthropic";
import { createCloudTranslator, LLM_PORT } from "./cloud";

/** Переводчик по настройкам: Chrome — по умолчанию; Claude без ключа — «нужен ключ». */
export function chooseTranslator(
	provider: unknown,
	key: unknown,
	cloud: () => Translator,
): TranslatorChoice {
	if (!isProvider(provider) || provider === "chrome") return { kind: "pack" };
	if (typeof key !== "string" || !key.trim()) return { kind: "needs-key" };
	return { kind: "cloud", translator: cloud() };
}

/**
 * В контент-скрипте: выбор переводчика из `chrome.storage.local`, на лету при смене настроек.
 * Пока настройки не прочитаны — `loading`: не начинать перевод не тем переводчиком.
 */
export function loadTranslatorChoice(): ReadonlySignal<TranslatorChoice> {
	const choice = signal<TranslatorChoice>({ kind: "loading" });
	let claude: Translator | null = null;
	const cloud = () => {
		claude ??= createCloudTranslator(CLAUDE_INFO, () =>
			browser.runtime.connect({ name: LLM_PORT }),
		);
		return claude;
	};
	const read = () =>
		browser.storage.local.get([PROVIDER_KEY, ANTHROPIC_KEY]).then(
			(values) => {
				choice.value = chooseTranslator(
					values[PROVIDER_KEY],
					values[ANTHROPIC_KEY],
					cloud,
				);
			},
			(error: unknown) => {
				console.warn("[Words EX] настройки перевода не прочитались", error);
				choice.value = { kind: "pack" };
			},
		);
	onSettingsChange([PROVIDER_KEY, ANTHROPIC_KEY], () => void read());
	void read();
	return choice;
}
