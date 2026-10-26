import Anthropic from "@anthropic-ai/sdk";
import { browser, defineBackground } from "#imports";
import { ANTHROPIC_KEY } from "../adapters/settings";
import { createClaudeTranslator } from "../adapters/translators/anthropic";
import { LLM_PORT, serveLlmPort } from "../adapters/translators/cloud";
import type { Translator } from "../core/ports";
import { openDb } from "../db/schema";
import { serveDb } from "../db/serve";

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
