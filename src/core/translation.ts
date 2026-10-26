import type { Cue } from "./cues";

/** Кто переводит (F14): по провайдеру, модели и версии промпта живёт кэш. */
export interface TranslatorInfo {
	provider: string;
	model: string;
	/** Растёт, когда меняется то, что уходит переводчику: промпт, очистка, разбиение строк. */
	promptVersion: number;
	kind: "local" | "cloud";
}

/** Идиома от LLM (F4): номера токенов `tokenize` и само выражение. Chrome Translator их не даёт. */
export interface Idiom {
	tokens: number[];
	expr: string;
	meaning: string;
}

/** Почему строка переведена запасным провайдером (F4, этап 9). */
export type FallbackReason = "refusal" | "invalid" | "limit" | "network";

export interface CueTranslation {
	ru: string;
	idioms: Idiom[];
	fallback?: FallbackReason;
}

/** Переведённая пачка: id первой и последней фразы. */
export interface BatchMark {
	range: [string, string];
	status: "done";
}

export interface TranslationHead {
	/** `trackKey:provider:model:promptVersion` (F4) */
	key: string;
	trackKey: string;
	provider: string;
	model: string;
	promptVersion: number;
}

/** Перевод дорожки (SPEC §5, `translations`). Глоссарий и синопсис добавит этап 7. */
export interface TranslationRecord extends TranslationHead {
	byCue: Record<string, CueTranslation>;
	batches: BatchMark[];
}

export const translationKey = (trackKey: string, info: TranslatorInfo) =>
	`${trackKey}:${info.provider}:${info.model}:${info.promptVersion}`;

export const headOf = (
	trackKey: string,
	info: TranslatorInfo,
): TranslationHead => ({
	key: translationKey(trackKey, info),
	trackKey,
	provider: info.provider,
	model: info.model,
	promptVersion: info.promptVersion,
});

/** Фразы, перевода которых в записи ещё нет. */
export const missingCues = (
	cues: readonly Cue[],
	record: TranslationRecord | null,
): Cue[] => cues.filter((cue) => !record?.byCue[cue.id]);

// Пачка — 50 фраз (F4: 40–60). Порядок — по дорожке, приоритет очереди — этап 8.
export const BATCH_SIZE = 50;

export function batchesOf<T>(items: readonly T[], size = BATCH_SIZE): T[][] {
	const batches: T[][] = [];
	for (let i = 0; i < items.length; i += size)
		batches.push(items.slice(i, i + size));
	return batches;
}
