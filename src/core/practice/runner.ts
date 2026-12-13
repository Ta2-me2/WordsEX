import { computed, type ReadonlySignal, signal } from "@preact/signals";
import type { PlayerControl } from "../ports";
import { activeStage } from "./active";
import {
	canPassAsRight,
	canSkip,
	createGame,
	type Deck,
	type Game,
	type GameEffect,
	type GameEvent,
	isEnding,
	nextRoundOf,
	roundLines,
	step,
} from "./game";
import type { Resume } from "./memory";
import { createStopwatch } from "./stopwatch";

export interface PracticeStep {
	game: Game;
	deck: Deck;
	effects: readonly GameEffect[];
}

export type Command =
	| "again"
	| "slower"
	| "skip"
	| "check"
	| "next"
	| "letter"
	| "word"
	| "meaning"
	| "showMe"
	| "iWasRight"
	| "practiceMissed"
	| "nextRound"
	| "muteLine"
	| "toggle";

/** Раньше этого места старт «отсюда» не отличается от старта с начала. */
export const HERE_MIN_MS = 5000;

const BACKGROUND_STEP_MS = 400;

const HEARD: ReadonlySet<string> = new Set([
	"record",
	"mute",
	"moved",
	"finished",
]);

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
	/** Клип доигрывает под итогами. */
	outro: ReadonlySignal<boolean>;
	/** Место видео на старте. */
	place: ReadonlySignal<number>;
	/** Место на старте выбрали ползунком. */
	moved: ReadonlySignal<boolean>;
	/** Ползунок видео сейчас можно двигать. */
	scrubbable: ReadonlySignal<boolean>;
	/** Ползунок взяли: до `jump` игра видео не трогает. */
	scrub(): void;
	/** Ползунок отпустили. */
	jump(ms: number): void;
	/** Строк в следующем круге; не в итогах или круга нет — 0. */
	nextLines: ReadonlySignal<number>;
	refreshPlace(): number;
	begin(deck: Deck, how?: "start" | "here"): void;
	resume(resume: Resume): void;
	/** Шаги с ответом, итогами или убранным словом. */
	listen(cb: (step: PracticeStep) => void): void;
	send(command: Command): void;
	/** Убрать слово на всём видео. */
	muteWord(word: number): void;
	setBox(box: number, text: string): void;
	/** `stay` — набор через IME (Я9c): фокус на последнем слове. */
	fill(box: number, words: readonly string[], stay?: boolean): void;
	frame(ms: number): void;
	/** Вкладка на фоне: кадров нет, только редкий `timeupdate`. */
	background(ms: number, rate: number): void;
	external(): void;
	setAd(on: boolean): void;
	stop(): void;
}

export { activeStage };

const mustStand = ({ stage }: Game) =>
	stage.kind === "start" ||
	stage.kind === "typing" ||
	(stage.kind === "finished" && !stage.outro) ||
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
	const place = signal(0);
	const moved = signal(false);
	let scrubbing = false;
	const scrubbable = computed(() => {
		const { mode, stage } = game.value;
		return !ad.value && (mode === "clip" || stage.kind === "finished");
	});
	let stopped = false;
	const watch = createStopwatch();
	const listeners: ((step: PracticeStep) => void)[] = [];

	const outro = computed(() => {
		const { stage } = game.value;
		return stage.kind === "finished" && stage.outro;
	});
	const apply = (effect: GameEffect) => {
		if (effect.type === "seek") player.seek(effect.ms);
		else if (effect.type === "play") player.play();
		else if (effect.type === "pause") player.pause();
		else if (effect.type === "rate") deps.slow(effect.slow);
		else if (effect.type === "focus") deps.focus(effect.box);
		// `record` и `finished` — слушателям: память и дневник.
	};
	const dispatch = (event: GameEvent, ms = player.currentMs()) => {
		const cards = deck.peek();
		if (stopped || !cards) return;
		const at = now();
		const spentMs = watch.before(event, at);
		if (event.type === "check") event = { ...event, spentMs };
		const result = step(game.peek(), event, cards);
		if (result.game !== game.peek()) game.value = result.game;
		watch.after(event, game.peek(), at);
		for (const effect of result.effects) apply(effect);
		skippable.value = canSkip(game.peek(), cards, ms);
		const { effects } = result;
		if (!effects.some((e) => HEARD.has(e.type))) return;
		const heard: PracticeStep = { game: game.peek(), deck: cards, effects };
		for (const listener of listeners) listener(heard);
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
		outro,
		place,
		moved,
		scrubbable,
		scrub() {
			scrubbing = !stopped && scrubbable.peek();
		},
		jump(ms) {
			if (!scrubbing) return;
			scrubbing = false;
			const { stage } = game.peek();
			if (stage.kind === "start") {
				place.value = ms;
				moved.value = true;
				player.pause();
			} else if (stage.kind === "finished") {
				if (!stage.outro) player.pause();
			} else dispatch({ type: "jump", ms, at: now() }, ms);
		},
		nextLines: computed(() => {
			const cards = deck.value;
			if (!cards || game.value.stage.kind !== "finished") return 0;
			const round = nextRoundOf(game.value, cards);
			return round === null ? 0 : roundLines(game.value, cards, round);
		}),
		refreshPlace() {
			// В рекламе время плеера чужое.
			if (!stopped && !ad.peek() && game.peek().stage.kind === "start")
				place.value = player.currentMs();
			return place.peek();
		},
		begin(cards, how = "start") {
			if (stopped || deck.peek() || ad.peek()) return;
			if (!cards.rounds.length) return;
			deck.value = cards;
			dispatch({
				type: "start",
				seekMs: how === "start" ? 0 : null,
				nowMs: player.currentMs(),
				at: now(),
			});
		},
		resume({ game: saved, deck: cards, to, target }) {
			if (stopped || deck.peek() || ad.peek()) return;
			game.value = saved;
			deck.value = cards;
			dispatch({ type: "resume", to, target, at: now() });
		},
		listen(cb) {
			listeners.push(cb);
		},
		send(command) {
			switch (command) {
				case "toggle": {
					const cards = deck.peek();
					if (stopped || ad.peek() || !cards || !outro.peek()) return;
					if (!player.paused()) player.pause();
					else if (!isEnding(cards, player.currentMs())) player.play();
					return;
				}
				case "again":
				case "slower":
				case "skip":
				case "check":
				case "next":
				case "muteLine":
					return dispatch({
						type: command,
						nowMs: player.currentMs(),
						at: now(),
					});
				case "practiceMissed":
				case "nextRound":
					return dispatch({ type: command, at: now() });
				default:
					return dispatch({ type: command });
			}
		},
		muteWord: (word) =>
			dispatch({
				type: "muteWord",
				word,
				nowMs: player.currentMs(),
				at: now(),
			}),
		setBox: (box, text) => dispatch({ type: "setBox", box, text }),
		fill: (box, words, stay) =>
			dispatch({ type: "fill", box, words, ...(stay && { stay }) }),
		frame(ms) {
			if (stopped || scrubbing) return;
			if (!ad.peek() && game.peek().stage.kind === "start") place.value = ms;
			dispatch({ type: "frame", ms, at: now() }, ms);
			// Страховка: видео мог запустить сайт после рекламы или чат попапа, закрываясь.
			if (!ad.peek() && mustStand(game.peek()) && !player.paused())
				player.pause();
		},
		background(ms, rate) {
			// До следующего события клип уйдёт вперёд, а после `ended` паузу ставить поздно.
			this.frame(outro.peek() ? ms + BACKGROUND_STEP_MS * rate : ms);
		},
		external() {
			if (!scrubbing) dispatch({ type: "external" });
		},
		setAd(on) {
			if (stopped || on === ad.peek()) return;
			ad.value = on;
			scrubbing = false;
			dispatch({ type: "ad", on, at: now() });
		},
		stop() {
			stopped = true;
		},
	};
}
