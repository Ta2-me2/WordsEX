import { activeStage } from "./active";
import type { Game, GameEvent } from "./game";

/** Без нажатий дольше этого — человек отошёл. */
export const IDLE_MS = 60_000;

const TYPING: ReadonlySet<GameEvent["type"]> = new Set([
	"setBox",
	"fill",
	"letter",
	"word",
	"showMe",
]);

/**
 * Время угадывания одной строки (F16): от паузы в конце фразы или от первой буквы — что раньше —
 * до «Check». Клип, реклама и чтение результата не в счёт.
 */
export function createStopwatch(): {
	/** До шага игры: сколько уже угадывали. */
	before(event: GameEvent, at: number): number;
	/** После шага. */
	after(event: GameEvent, game: Game, at: number): void;
} {
	let index: number | null = null;
	let started = false;
	let last: number | null = null;
	let ms = 0;
	return {
		before(event, at) {
			// Кадры идут и без человека: нажатием не считаются.
			if (last !== null && event.type !== "frame") {
				ms += Math.min(IDLE_MS, Math.max(0, at - last));
				last = at;
			}
			return ms;
		},
		after(event, game, at) {
			const stage = activeStage(game);
			const writing = stage.kind === "phrase" || stage.kind === "typing";
			const now = writing ? stage.turn.index : null;
			if (now !== index) {
				index = now;
				started = false;
				last = null;
				ms = 0;
			}
			if (stage.kind === "typing" || (writing && TYPING.has(event.type)))
				started = true;
			if (!started || game.stage.kind === "suspended") last = null;
			else last ??= at;
		},
	};
}
