import type { ActiveStage, Game } from "./game";

/** Стадия игры; в рекламе — та, к которой вернёмся. */
export const activeStage = (game: Game): ActiveStage =>
	game.stage.kind === "suspended" ? game.stage.back : game.stage;
