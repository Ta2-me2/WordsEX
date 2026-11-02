import type { WordRow } from "./collection";
import type { PeekRow } from "./diary";
import type { TranslationRecord } from "./translation";
import type { VideoMeta } from "./video";

// Что уходит в Words (F9). Формат файла ядро не знает: его пишет приёмник (`WordsSink`).

/** Клип для пакета. Откуда он взят, писателю неважно. */
export interface ExportClip {
	bytes: Uint8Array;
	ext: "m4a" | "wav";
	seconds?: number;
}

/** Фраза-карточка: реплика дневника и её перевод. Перевода нет — пустая строка. */
export interface ExportPhrase {
	text: string;
	startMs: number;
	firstAt: number;
	audioKey?: string;
	translation: string;
}

/** Что уходит в Words: только слова и фразы одной серии. */
export interface ExportPack {
	video: VideoMeta;
	words: readonly WordRow[];
	phrases: readonly ExportPhrase[];
	/** По `audioKey`. Клипа нет — запись уходит без звука. */
	clips: ReadonlyMap<string, ExportClip>;
}

/** Готовый файл. */
export interface WordsFile {
	name: string;
	bytes: Uint8Array;
}

type Span = Pick<PeekRow, "cueId" | "startMs" | "endMs">;

/**
 * Одна реплика: тот же `cueId` или перекрытие не меньше половины короткой из двух. Один `cueId`
 * не годится: у автосубтитров фраза до нарезки LLM и после неё имеет разные id (DECISIONS п. 153).
 * Любое касание не годится тоже: реплики людей заходят друг на друга на сотни миллисекунд.
 */
export function sameLine(a: Span, b: Span): boolean {
	if (a.cueId === b.cueId) return true;
	const overlap = Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs);
	const shorter = Math.min(a.endMs - a.startMs, b.endMs - b.startMs);
	return overlap > 0 && overlap * 2 >= shorter;
}

/**
 * Фразы-карточки (F7): отмеченные реплики дневника без слова коллекции, по времени.
 * `words` — все слова серии, и уже экспортированные тоже: реплика с экспортированным словом
 * карточкой не становится. Этап 20 не должен передавать сюда отфильтрованный список.
 */
export function phraseCards(
	peeks: readonly PeekRow[],
	words: readonly WordRow[],
): PeekRow[] {
	return peeks
		.filter(
			(peek) =>
				peek.selected &&
				peek.text.trim() !== "" &&
				!words.some((word) => sameLine(word, peek)),
		)
		.sort((a, b) => a.startMs - b.startMs);
}

/**
 * Перевод реплики из всех переводов дорожки; нет ни одного — пустая строка. Лучше облачный, чем
 * Chrome; без запасного перевода; новее версия промпта; полнее запись; при равенстве — по ключу,
 * чтобы результат не зависел от порядка.
 */
export function peekTranslation(
	records: readonly TranslationRecord[],
	cueId: string,
): string {
	const ru = (record: TranslationRecord) => record.byCue[cueId]?.ru ?? "";
	const best = records
		.filter((record) => ru(record).trim() !== "")
		.sort(
			(a, b) =>
				Number(a.provider === "chrome") - Number(b.provider === "chrome") ||
				Number(!!a.byCue[cueId]?.fallback) -
					Number(!!b.byCue[cueId]?.fallback) ||
				b.promptVersion - a.promptVersion ||
				Object.keys(b.byCue).length - Object.keys(a.byCue).length ||
				(a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
		)[0];
	return best ? ru(best) : "";
}
