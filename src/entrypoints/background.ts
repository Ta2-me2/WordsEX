import Anthropic from "@anthropic-ai/sdk";
import { browser, defineBackground } from "#imports";
import { ANTHROPIC_KEY } from "../adapters/settings";
import { serveTabStatus, USAGE_AT_KEY } from "../adapters/tab-status";
import {
	CLAUDE_INFO,
	createClaudeTranslator,
	type UsageMeta,
} from "../adapters/translators/anthropic";
import { LLM_PORT, serveLlmPort } from "../adapters/translators/cloud";
import type { Translator } from "../core/ports";
import { costOf, type Tokens } from "../core/usage";
import { addUsage } from "../db/library";
import { openDb, type WordsDb } from "../db/schema";
import { serveDb } from "../db/serve";

// БД открывается в `main`: модуль точки входа WXT импортирует ещё и при сборке.
let db: WordsDb | null = null;
const spent = { input: 0, output: 0, usd: 0 };

/**
 * Каждый реальный запрос к Claude — строка `usage` (F4): по ней панель считает цену серии.
 * В консоль фона — то же с начала его жизни: для сверки с консолью Anthropic.
 */
function recordUsage(usage: Anthropic.Usage, meta: UsageMeta) {
	const tokens: Tokens = {
		input: usage.input_tokens,
		output: usage.output_tokens,
		cacheRead: usage.cache_read_input_tokens ?? 0,
		cacheWrite: usage.cache_creation_input_tokens ?? 0,
	};
	const costUsd = CLAUDE_INFO.price ? costOf(tokens, CLAUDE_INFO.price) : 0;
	const tokensIn = tokens.input + tokens.cacheRead + tokens.cacheWrite;
	spent.input += tokensIn;
	spent.output += tokens.output;
	spent.usd += costUsd;
	console.info(
		`[Words EX] Claude ${meta.kind}: вход ${tokens.input} (кэш ${tokens.cacheRead}/${tokens.cacheWrite}), выход ${tokens.output}; ` +
			`всего вход ${spent.input}, выход ${spent.output}, ≈ $${spent.usd.toFixed(4)}`,
	);
	if (!meta.videoKey || !db) return;
	addUsage(db, {
		videoKey: meta.videoKey,
		kind: meta.kind,
		provider: CLAUDE_INFO.provider,
		model: CLAUDE_INFO.model,
		tokensIn,
		tokensOut: tokens.output,
		costUsd,
		at: Date.now(),
	})
		.then(() => browser.storage.session.set({ [USAGE_AT_KEY]: Date.now() }))
		.catch((error: unknown) =>
			console.warn("[Words EX] usage не записался", error),
		);
}

// Подготовка и пачка у Haiku 5.5 отвечают за секунды — десятки секунд.
const REQUEST_TIMEOUT_MS = 90_000;

// Переводчик на текущий ключ: ключ читаем на каждый запрос, клиент держим, пока ключ тот же.
let claude: { key: string; translator: Translator } | null = null;

async function claudeTranslator(): Promise<Translator | null> {
	const key = (await browser.storage.local.get(ANTHROPIC_KEY))[ANTHROPIC_KEY];
	if (typeof key !== "string" || !key) return null;
	if (claude?.key !== key)
		claude = {
			key,
			// Без повторов SDK: лимит и сбой сети повторяет ядро (`core/retry.ts`), потом — запасной Chrome.
			translator: createClaudeTranslator(
				new Anthropic({
					apiKey: key,
					dangerouslyAllowBrowser: true,
					maxRetries: 0,
					// Запрос, повисший на соединении после смены сети, — сбой сети через 90 с,
					// а не через 10 мин по умолчанию: его повторит ядро.
					timeout: REQUEST_TIMEOUT_MS,
				}),
				recordUsage,
			),
		};
	return claude.translator;
}

export default defineBackground(() => {
	console.info("[Words EX] background");
	browser.sidePanel
		.setPanelBehavior({ openPanelOnActionClick: true })
		.catch(console.error);
	db = openDb();
	serveDb(db);
	serveTabStatus();
	browser.runtime.onConnect.addListener((port) => {
		if (port.name === LLM_PORT) serveLlmPort(port, claudeTranslator);
	});
});
