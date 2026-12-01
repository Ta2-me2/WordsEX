import { activeStage } from "./active";
import { type Deck, type Game, linesIn } from "./game";
import type { Resume } from "./memory";

/** Строки круга, а не время: последняя написана — `done` равно `total`. */
export interface Share {
	done: number;
	total: number;
}

function share(game: Game, deck: Deck, from: number, checked: boolean): Share {
	const end = deck.rounds[game.round]?.to ?? 0;
	const ahead =
		game.mode === "missed" ? game.queue.length : linesIn(game, deck, from, end);
	const now = checked ? 1 : 0;
	const done = game.answers.length + now;
	return { done, total: done + Math.max(0, ahead - now) };
}

const whole = (game: Game): Share => ({
	done: game.answers.length,
	total: game.answers.length,
});

/** До старта — `null`. */
export function shareOf(game: Game, deck: Deck | null): Share | null {
	const stage = activeStage(game);
	if (!deck || stage.kind === "start") return null;
	if (stage.kind === "finished") return whole(game);
	const from = "turn" in stage ? stage.turn.index : stage.target;
	return share(game, deck, from, stage.kind === "marked");
}

/** Где остановились в прошлый раз. */
export const resumeShare = ({ game, deck, target }: Resume): Share =>
	target === null ? whole(game) : share(game, deck, target, false);

/** Доля полоски. Пустой круг пройден целиком. */
export const partOf = ({ done, total }: Share): number =>
	total ? done / total : 1;
