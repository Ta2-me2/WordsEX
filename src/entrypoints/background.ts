import Anthropic from "@anthropic-ai/sdk";
import { browser, defineBackground } from "#imports";
import { ANTHROPIC_KEY } from "../adapters/settings";
import { createClaudeTranslator } from "../adapters/translators/anthropic";
import { LLM_PORT, serveLlmPort } from "../adapters/translators/cloud";
import type { Translator } from "../core/ports";
import { openDb } from "../db/schema";
import { serveDb } from "../db/serve";

// Цены Haiku 5.5 за 1M токенов (промпт до 100K): вход, выход, чтение и запись кэша на 5 мин.
const PRICE = { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 };
const spent = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0 };

// Пока нет таблицы `usage` (этап 8): токены и примерная цена — в консоль фона, с начала его жизни.
function logUsage(usage: Anthropic.Usage) {
	const now = {
		input: usage.input_tokens,
		output: usage.output_tokens,
		cacheRead: usage.cache_read_input_tokens ?? 0,
		cacheWrite: usage.cache_creation_input_tokens ?? 0,
	};
	for (const k of Object.keys(now) as (keyof typeof now)[]) {
		spent[k] += now[k];
		spent.usd += (now[k] * PRICE[k]) / 1e6;
	}
	console.info(
		`[Words EX] Claude: вход ${now.input} (кэш ${now.cacheRead}/${now.cacheWrite}), выход ${now.output}; ` +
			`всего вход ${spent.input}, выход ${spent.output}, ≈ $${spent.usd.toFixed(4)}`,
	);
}

// Переводчик на текущий ключ: ключ читаем на каждый запрос, клиент держим, пока ключ тот же.
let claude: { key: string; translator: Translator } | null = null;

async function claudeTranslator(): Promise<Translator | null> {
	const key = (await browser.storage.local.get(ANTHROPIC_KEY))[ANTHROPIC_KEY];
	if (typeof key !== "string" || !key) return null;
	if (claude?.key !== key)
		claude = {
			key,
			// Повторы при 429 и сбоях сети — этап 9, сейчас пачка просто пропускается.
			translator: createClaudeTranslator(
				new Anthropic({
					apiKey: key,
					dangerouslyAllowBrowser: true,
					maxRetries: 0,
				}),
				logUsage,
			),
		};
	return claude.translator;
}

export default defineBackground(() => {
	console.info("[Words EX] background");
	browser.sidePanel
		.setPanelBehavior({ openPanelOnActionClick: true })
		.catch(console.error);
	serveDb(openDb());
	browser.runtime.onConnect.addListener((port) => {
		if (port.name === LLM_PORT) serveLlmPort(port, claudeTranslator);
	});
});
