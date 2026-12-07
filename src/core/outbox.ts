import type { LangCode } from "./languages";
import { deckPath, type VideoMeta } from "./video";

// Очередь отправки в Words (этап М4, docs/BRIDGE.md): слова из «+» и отмены из ✓.

export interface RemoveItem {
	learningCode: LangCode;
	nativeCode: LangCode;
	deck: string;
	term: string;
}

export type OutboxRow =
	| {
			seq?: number;
			kind: "add";
			wordId: string;
			/** Раньше этого времени слово не уходит: LLM ещё уточняет значение. */
			readyAt: number;
			/** `push` начат: отмена не вынимает запись, а ставит `remove` за ней. */
			sending?: boolean;
	  }
	| { seq?: number; kind: "remove"; wordId: string; item: RemoveItem }
	| {
			seq?: number;
			kind: "pack";
			videoKey: string;
			/** Слова с клипом этого сбора; уйдут только те, что уже в Words (`sentDeck`). */
			wordIds: string[];
			/** Фразы-карточки, ещё не ушедшие, и получившие клип этим сбором. */
			peekKeys: string[];
			/** Язык значений на момент сбора (27h): пакет — в профиль этого языка. Нет — русский. */
			lang?: LangCode;
			/** Изучаемый язык слов и фраз пакета (Я7a): профиль `learning → lang`. Нет — английский. */
			learning?: LangCode;
	  };

export type AddRow = Extract<OutboxRow, { kind: "add" }>;
export type PackRow = Extract<OutboxRow, { kind: "pack" }>;

/** «Родитель › Колода» или просто имя: как колода слов серии названа в пакете. */
export function deckFullName(video: VideoMeta, hear = false): string {
	const { parent, name } = deckPath(video, hear);
	return parent ? `${parent} › ${name}` : name;
}

export const removeItemOf = (
	deck: string,
	term: string,
	nativeCode: LangCode = "ru",
	learningCode: LangCode = "en",
): RemoveItem => ({
	learningCode,
	nativeCode,
	deck,
	term,
});

/** Отказ насовсем: повтор ничего не изменит. */
export const PERMANENT_CODES: readonly string[] = [
	"bad-request",
	"too-big",
	"version",
];

/** Ответа нет, но пакет мог дойти (решение 11 плана М4). */
export const UNCERTAIN_CODES: readonly string[] = [
	"comm",
	"exited",
	"bad-reply",
	"unknown",
];

/** Страховка: слово уходит само, если вкладку закрыли до конца уточнения значения. */
export const READY_DELAY_MS = 60_000;
