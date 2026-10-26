import type { Cue } from "./cues";

/** Кто переводит (F14): по провайдеру, модели и версии промпта живёт кэш. */
export interface TranslatorInfo {
	provider: string;
	model: string;
	/** Растёт, когда меняется то, что уходит переводчику: промпт, очистка, разбиение строк. */
	promptVersion: number;
	kind: "local" | "cloud";
	/** Имя для меню; в ключ кэша не входит. */
	label?: string;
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

/** Имя или термин серии и как его писать по-русски. */
export interface GlossaryItem {
	en: string;
	ru: string;
	note?: string;
}

/** Пол персонажа: по нему род глаголов в переводе. */
export interface Character {
	name: string;
	gender: "m" | "f" | "unknown";
}

/** Подготовка (F4, шаг 1): один запрос на всю дорожку, дальше уходит в каждую пачку. */
export interface Prep {
	glossary: GlossaryItem[];
	characters: Character[];
	synopsis: string;
}

/** Перевод дорожки (SPEC §5, `translations`). Подготовка есть только у облачных провайдеров. */
export interface TranslationRecord extends TranslationHead, Partial<Prep> {
	byCue: Record<string, CueTranslation>;
	batches: BatchMark[];
}

/** Перевод фразы из пачки; идиомы даёт только LLM. */
export interface BatchItem {
	id: string;
	ru: string;
	idioms?: Idiom[];
}

/** Что пачка видит вокруг себя (F4, шаг 2): соседи только для контекста, их не переводим. */
export interface BatchContext {
	before: readonly Cue[];
	after: readonly Cue[];
	prep?: Prep;
}

export const CONTEXT_SIZE = 5;

/** До `n` соседей пачки с каждой стороны — по полной дорожке, переведены они или нет. */
export function neighborsOf(
	cues: readonly Cue[],
	batch: readonly Cue[],
	n = CONTEXT_SIZE,
): { before: Cue[]; after: Cue[] } {
	const first = batch[0];
	const last = batch.at(-1);
	// По id: в фоне фразы — копии из сообщения.
	const from = first ? cues.findIndex((c) => c.id === first.id) : -1;
	const to = last ? cues.findIndex((c) => c.id === last.id) : -1;
	if (from < 0 || to < 0) return { before: [], after: [] };
	return {
		before: cues.slice(Math.max(0, from - n), from),
		after: cues.slice(to + 1, to + 1 + n),
	};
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

/** Перевод в «всегда» (F2): открыт, размыт до наведения или ↑, скрыт до ↑. */
export type Display = "open" | "blur" | "hidden";

/** Что с переводчиком — то же, что `PackState` в `translate-runner`, без прогресса. */
export type PackKind =
	| "checking"
	| "unavailable"
	| "needs-download"
	| "downloading"
	| "ready"
	| "needs-key"
	| "bad-key";

export interface TranslationView {
	text: string;
	/** `note` — не перевод, а пояснение: готовится, нужен пакет, недоступен. */
	look: "open" | "blur" | "note";
}

/**
 * Строка перевода под фразой (F2, F3). «На слух» — только по ↑ при любом способе.
 * «Всегда» — по способу; пояснение вместо перевода — только по ↑, чтобы не висело под каждой строкой.
 */
export function translationView(input: {
	mode: "hear" | "always";
	display: Display;
	reveal: boolean;
	ru: string | undefined;
	pack: PackKind;
}): TranslationView | null {
	const { mode, display, reveal, ru, pack } = input;
	if (!ru) {
		if (!reveal) return null;
		return { text: noteFor(pack), look: "note" };
	}
	if (reveal) return { text: ru, look: "open" };
	if (mode === "hear" || display === "hidden") return null;
	return { text: ru, look: display };
}

function noteFor(pack: PackKind): string {
	switch (pack) {
		case "unavailable":
			return "перевод недоступен в этом браузере";
		case "needs-download":
			return "нажмите кнопку Words EX, чтобы скачать перевод";
		case "needs-key":
			return "нужен ключ Anthropic в настройках Words EX";
		case "bad-key":
			return "ключ Anthropic не подошёл — проверьте его в настройках Words EX";
		default:
			return "перевод готовится…";
	}
}
