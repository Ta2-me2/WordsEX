import { deckPath, type VideoMeta } from "./video";

// Очередь отправки в Words (этап М4, docs/BRIDGE.md): слова из «+» и отмены из ✓.

export interface RemoveItem {
	learningCode: "en";
	nativeCode: "ru";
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
	| { seq?: number; kind: "remove"; wordId: string; item: RemoveItem };

/** «Родитель › Колода» или просто имя: как колода слов серии названа в пакете. */
export function deckFullName(video: VideoMeta): string {
	const { parent, name } = deckPath(video);
	return parent ? `${parent} › ${name}` : name;
}

export const removeItemOf = (deck: string, term: string): RemoveItem => ({
	learningCode: "en",
	nativeCode: "ru",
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
