import { relocate } from "../asr";
import type { Cue } from "../cues";
import type { DiaryStore } from "../diary";
import type { Deck } from "./game";
import type { PracticeRunner } from "./runner";
import type { Answer } from "./stats";

// Ошибки игры — в дневник «не расслышал» (F7, F16).

/** Реплика дневника за этот ответ; писать нечего — `null`. */
export function missedCue(
	answer: Answer,
	deck: Deck,
	cues: readonly Cue[],
): Cue | null {
	if (answer.kind !== "wrong" && !answer.revealed) return null;
	// Повторы строки — одна запись: в Words уйдёт одна карточка.
	const first = deck.phrases.find(({ key }) => key === answer.key);
	if (!first) return null;
	const { cue } = first;
	// Нарезка LLM могла прийти посреди игры: перевод есть только у нынешних реплик.
	const id = cues.some((now) => now.id === cue.id)
		? cue.id
		: relocate(cue, cues);
	return cues.find((now) => now.id === id) ?? cue;
}

export function keepDiary(deps: {
	runner: Pick<PracticeRunner, "listen">;
	store: DiaryStore;
	/** Дорожка игры; видео уже другое — `null`. */
	track(): { videoKey: string; trackKey: string } | null;
	cues(): readonly Cue[];
}): void {
	deps.runner.listen(({ deck, effects }) => {
		for (const item of effects) {
			if (item.type !== "record") continue;
			const cue = missedCue(item.answer, deck, deps.cues());
			const track = deps.track();
			if (!cue || !track) continue;
			deps.store
				.notePeek({
					...track,
					cueId: cue.id,
					text: cue.text,
					startMs: cue.startMs,
					endMs: cue.endMs,
				})
				.catch((error: unknown) =>
					console.warn("[Words EX] дневник не записался", error),
				);
		}
	});
}
