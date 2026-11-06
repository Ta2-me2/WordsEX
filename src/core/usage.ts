import type { Price } from "./translation";

/** Что за запрос к LLM (SPEC §5, `usage`). */
export type UsageKind = "prepare" | "batch" | "lookup" | "explain" | "chat";

/** Токены одного запроса: вход, выход, чтение и запись кэша промпта. */
export interface Tokens {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

/**
 * Строка `usage` (SPEC §5): один реальный запрос, попадание в кэш не пишется.
 * `tokensIn` — весь вход: обычный, чтение и запись кэша; цена считается по каждому отдельно.
 */
export interface UsageRow {
	id?: number;
	videoKey: string;
	kind: UsageKind;
	provider: string;
	model: string;
	tokensIn: number;
	tokensOut: number;
	costUsd: number;
	at: number;
}

/** Сколько стоит запрос по цене провайдера за 1M токенов. */
export const costOf = (tokens: Tokens, price: Price): number =>
	(tokens.input * price.input +
		tokens.output * price.output +
		tokens.cacheRead * price.cacheRead +
		tokens.cacheWrite * price.cacheWrite) /
	1e6;

/** Итог серии для панели (F4, F12). */
export interface UsageTotal {
	requests: number;
	tokensIn: number;
	tokensOut: number;
	costUsd: number;
}

export const sumUsage = (rows: readonly UsageRow[]): UsageTotal =>
	rows.reduce<UsageTotal>(
		(sum, row) => ({
			requests: sum.requests + 1,
			tokensIn: sum.tokensIn + row.tokensIn,
			tokensOut: sum.tokensOut + row.tokensOut,
			costUsd: sum.costUsd + row.costUsd,
		}),
		{ requests: 0, tokensIn: 0, tokensOut: 0, costUsd: 0 },
	);
