import { computed, type ReadonlySignal, signal } from "@preact/signals";
import type { PlayerControl } from "../ports";
import { askedCount } from "./deck";
import {
	type ActiveStage,
	canPassAsRight,
	canSkip,
	createGame,
	type Deck,
	type Game,
	type GameEffect,
	type GameEvent,
	step,
} from "./game";

export type Command =
	| "again"
	| "slower"
	| "skip"
	| "check"
	| "next"
	| "letter"
	| "word"
	| "showMe"
	| "iWasRight"
	| "practiceMissed";

/** Ход одной игры: единственное место, где ядро встречается с плеером. */
export interface PracticeRunner {
	game: ReadonlySignal<Game>;
	/** `null` до «Start». */
	deck: ReadonlySignal<Deck | null>;
	ad: ReadonlySignal<boolean>;
	skippable: ReadonlySignal<boolean>;
	passable: ReadonlySignal<boolean>;
	/** Текст в кадре прятать: ответ ещё не проверен. */
	hiding: ReadonlySignal<boolean>;
	begin(deck: Deck): void;
	send(command: Command): void;
	setBox(box: number, text: string): void;
	fill(box: number, words: readonly string[]): void;
	frame(ms: number): void;
	external(): void;
	setAd(on: boolean): void;
	stop(): void;
}

/** Стадия игры; в рекламе — та, к которой вернёмся. */
export const activeStage = (game: Game): ActiveStage =>
	game.stage.kind === "suspended" ? game.stage.back : game.stage;

const mustStand = ({ stage }: Game) =>
	stage.kind === "start" ||
	stage.kind === "typing" ||
	stage.kind === "finished" ||
	(stage.kind === "marked" && !stage.playing);

export function createPracticeRunner(deps: {
	player: Pick<
		PlayerControl,
		"currentMs" | "paused" | "seek" | "play" | "pause"
	>;
	slow(on: boolean): void;
	focus(box: number): void;
	now?: () => number;
}): PracticeRunner {
	const { player } = deps;
	const now = deps.now ?? (() => performance.now());
	const game = signal(createGame());
	const deck = signal<Deck | null>(null);
	const ad = signal(false);
	const skippable = signal(false);
	let stopped = false;

	const apply = (effect: GameEffect) => {
		if (effect.type === "seek") player.seek(effect.ms);
		else if (effect.type === "play") player.play();
		else if (effect.type === "pause") player.pause();
		else if (effect.type === "rate") deps.slow(effect.slow);
		else if (effect.type === "focus") deps.focus(effect.box);
		// `record` и `finished` — память и дневник, Д4 и Д5.
	};
	const dispatch = (event: GameEvent, ms = player.currentMs()) => {
		const cards = deck.peek();
		if (stopped || !cards) return;
		const result = step(game.peek(), event, cards);
		if (result.game !== game.peek()) game.value = result.game;
		for (const effect of result.effects) apply(effect);
		skippable.value = canSkip(game.peek(), cards, ms);
	};

	return {
		game,
		deck,
		ad,
		skippable,
		passable: computed(
			() => !!deck.value && canPassAsRight(game.value, deck.value),
		),
		hiding: computed(() => {
			const { kind } = activeStage(game.value);
			return kind !== "marked" && kind !== "finished";
		}),
		begin(cards) {
			if (stopped || deck.peek() || ad.peek()) return;
			if (!askedCount(cards.phrases, cards.repeats)) return;
			deck.value = cards;
			dispatch({
				type: "start",
				seekMs: 0,
				nowMs: player.currentMs(),
				at: now(),
			});
		},
		send(command) {
			switch (command) {
				case "again":
				case "slower":
				case "skip":
				case "check":
				case "next":
					return dispatch({
						type: command,
						nowMs: player.currentMs(),
						at: now(),
					});
				case "practiceMissed":
					return dispatch({ type: command, at: now() });
				default:
					return dispatch({ type: command });
			}
		},
		setBox: (box, text) => dispatch({ type: "setBox", box, text }),
		fill: (box, words) => dispatch({ type: "fill", box, words }),
		frame(ms) {
			if (stopped) return;
			dispatch({ type: "frame", ms, at: now() }, ms);
			// Страховка: видео мог запустить сайт после рекламы или чат попапа, закрываясь.
			if (!ad.peek() && mustStand(game.peek()) && !player.paused())
				player.pause();
		},
		external: () => dispatch({ type: "external" }),
		setAd(on) {
			if (stopped || on === ad.peek()) return;
			ad.value = on;
			dispatch({ type: "ad", on, at: now() });
		},
		stop() {
			stopped = true;
		},
	};
}
