import type { Cue } from "./cues";
import type { Effect, NavKey, Step } from "./navigation";

// Дневник «не расслышал» (F7): какая фраза получает +1 и что уже звучало в этом просмотре.

/** Строка `peeks` (SPEC §5). Ключ — `videoKey:cueId`. */
export interface PeekRow {
	key: string;
	videoKey: string;
	cueId: string;
	/** Дорожка: по ней этап 19 найдёт перевод реплики. */
	trackKey: string;
	text: string;
	startMs: number;
	endMs: number;
	count: number;
	firstAt: number;
	lastAt: number;
	audioKey?: string;
	/** Чекбокс экспорта: по умолчанию отмечена. */
	selected: boolean;
	exportedAt?: number;
	/** Полное имя колоды «· на слух», куда фраза ушла мостом (М4b). */
	sentDeck?: string;
}

/** Что вкладка передаёт в запись; счётчик и даты ведёт БД. */
export type NewPeek = Pick<
	PeekRow,
	"videoKey" | "cueId" | "trackKey" | "text" | "startMs" | "endMs"
>;

/** Хранилище дневника; БД живёт в фоне. */
export interface DiaryStore {
	notePeek(peek: NewPeek): Promise<void>;
}

// Прыжок вперёд больше этого — перемотка, а не следующий кадр. Слайды дают кадр раз в секунду.
const FRAME_GAP_MS = 1500;
// Сколько фразы должно прозвучать: пауза в конце прошлой (до +100 мс) заходит в реплику встык.
const HEARD_MIN_MS = 300;

/** Куски видео, сыгранные в этом просмотре. Перемотка начинает новый кусок. */
export function createHeard() {
	let pieces: { from: number; to: number }[] = [];
	return {
		frame(ms: number) {
			const piece = pieces.at(-1);
			if (piece && ms >= piece.to && ms - piece.to <= FRAME_GAP_MS)
				piece.to = ms;
			else pieces.push({ from: ms, to: ms });
		},
		reset() {
			pieces = [];
		},
		has(cue: Cue) {
			const need = Math.min(HEARD_MIN_MS, cue.endMs - cue.startMs);
			return pieces.some(
				({ from, to }) =>
					Math.min(to, cue.endMs) - Math.max(from, cue.startMs) >= need,
			);
		},
	};
}

export type Heard = ReturnType<typeof createHeard>;

/**
 * Какая фраза получает +1 от этого нажатия (F7). В подсмотр с перемоткой ведут только ←/→/↓
 * в «на слух». → не записывает фразу, которая в этом просмотре ещё не звучала. Подсказка по ↑
 * (этап 35) — тоже «не расслышал», хотя перемотки нет.
 */
export function diaryCue(
	key: NavKey,
	step: Step,
	cues: readonly Cue[],
	heard: Pick<Heard, "has">,
): Cue | null {
	const { state, effects } = step;
	const did = (type: Effect["type"]) => effects.some((e) => e.type === type);
	const again =
		(state.kind === "peek" || state.kind === "replay") && did("seek");
	const hinted = state.kind === "hint" && did("hint");
	if (!again && !hinted) return null;
	const cue = cues[state.index];
	if (!cue) return null;
	return key === "ArrowRight" && !heard.has(cue) ? null : cue;
}
