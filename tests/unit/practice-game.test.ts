import { describe, expect, it } from "vitest";
import type { Cue } from "../../src/core/cues";
import { buildDeck } from "../../src/core/practice/deck";
import {
	canPassAsRight,
	canSkip,
	createGame,
	type Deck,
	fillBoxes,
	type Game,
	type GameEffect,
	type GameEvent,
	isComplete,
	nextRoundOf,
	roundLines,
	step,
} from "../../src/core/practice/game";
import { buildPhrases, planRounds } from "../../src/core/practice/phrases";

const cue = (i: number, startMs: number, endMs: number, text: string): Cue => ({
	id: String(i),
	startMs,
	endMs,
	text,
});

function deepFreeze<T>(value: T): T {
	if (value && typeof value === "object" && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const inner of Object.values(value)) deepFreeze(inner);
	}
	return value;
}

const deckOf = (
	cues: Cue[],
	opts: Partial<Pick<Deck, "repeats" | "level" | "asr">> = {},
	durationMs?: number,
): Deck => {
	const phrases = buildPhrases(cues, undefined, durationMs);
	const repeats = opts.repeats ?? "play";
	return deepFreeze({
		phrases,
		rounds: planRounds(phrases, repeats),
		repeats,
		level: opts.level ?? "all",
		asr: opts.asr ?? false,
	});
};

// Фразы через 10 с: длинные проигрыши, окно k-й — [10k + 9,7 с; 10k + 12,2 с].
const song = (
	texts: string[],
	opts?: Parameters<typeof deckOf>[1],
	durationMs?: number,
) =>
	deckOf(
		texts.map((text, k) =>
			cue(k, (k + 1) * 10_000, (k + 1) * 10_000 + 2000, text),
		),
		opts,
		durationMs,
	);
const from = (k: number) => (k + 1) * 10_000 - 300;
const end = (k: number) => (k + 1) * 10_000 + 2200;

const START: GameEvent = { type: "start", seekMs: 0, nowMs: 0, at: 0 };
const STOP: GameEvent = { type: "stop" };
// Часы после любой перемотки: кадр принимается сразу.
const frame = (ms: number, at = 1e6): GameEvent => ({ type: "frame", ms, at });
const key = (
	type: "again" | "slower" | "skip" | "check" | "next",
	nowMs = 0,
	at = 0,
): GameEvent => ({ type, nowMs, at });
const box = (i: number, text: string): GameEvent => ({
	type: "setBox",
	box: i,
	text,
});
const ad = (on: boolean): GameEvent => ({ type: "ad", on, at: 5 });
const fill = (text: string, i = 0): GameEvent => ({
	type: "fill",
	box: i,
	words: text.split(" "),
});

// Прогон с проверкой чистоты: вход заморожен, `known` (freeze его не держит) сверяется.
function apply(game: Game, event: GameEvent, deck: Deck) {
	deepFreeze(game);
	const before = [...game.known];
	const result = step(game, event, deck);
	expect([...game.known]).toEqual(before);
	return result;
}
function run(deck: Deck, events: GameEvent[], game = createGame()) {
	const effects: GameEffect[] = [];
	let current = game;
	for (const event of events) {
		const result = apply(current, event, deck);
		current = result.game;
		effects.push(...result.effects);
	}
	return { game: current, effects };
}
const kinds = (effects: GameEffect[]) => effects.map((e) => e.type);
const stageOf = (game: Game) => game.stage.kind;
const turnOf = (game: Game) => {
	const { stage } = game;
	const inner = stage.kind === "suspended" ? stage.back : stage;
	if (!("turn" in inner)) throw new Error(`нет фразы в ${inner.kind}`);
	return inner.turn;
};
const summaryOf = (game: Game) => {
	if (game.stage.kind !== "finished") throw new Error(game.stage.kind);
	return game.stage.summary;
};

// k-я фраза: звучит до конца, пишется, проверяется.
const hear = (k: number): GameEvent[] => [frame(from(k)), frame(end(k))];
const say = (k: number, text: string): GameEvent[] => [
	fill(text),
	key("check", end(k)),
	key("next", end(k)),
];
const round = (k: number, text: string) => [...hear(k), ...say(k, text)];

const two = song(["red cats", "blue dogs"]);
const typing = [START, ...hear(0)];
const markedBad = [...typing, fill("red dogs"), key("check", end(0))];

describe("ход", () => {
	it("старт → проигрыш → фраза → пауза → проверка → следующая", () => {
		const start = run(two, [START]);
		expect(stageOf(start.game)).toBe("lead");
		expect(start.effects).toEqual([{ type: "seek", ms: 0 }, { type: "play" }]);
		const lead = run(two, [frame(from(0) - 1)], start.game);
		expect(stageOf(lead.game)).toBe("lead");
		const sounds = run(two, [frame(from(0))], lead.game);
		expect(stageOf(sounds.game)).toBe("phrase");
		expect(sounds.effects).toEqual([]);
		expect(stageOf(run(two, [frame(end(0) - 1)], sounds.game).game)).toBe(
			"phrase",
		);
		const paused = run(two, [frame(end(0))], sounds.game);
		expect(stageOf(paused.game)).toBe("typing");
		expect(paused.effects).toEqual([{ type: "pause" }]);
		const marked = run(
			two,
			[box(0, "red"), box(1, "cats"), key("check")],
			paused.game,
		);
		expect(stageOf(marked.game)).toBe("marked");
		const next = run(two, [key("next", end(0))], marked.game);
		expect(next.game.stage).toMatchObject({
			kind: "lead",
			target: 1,
			after: 0,
		});
		expect(kinds(next.effects)).toEqual(["record", "play"]);
	});

	it("с текущего места и с места фразы", () => {
		const here = (nowMs: number, seekMs: number | null = null) =>
			run(two, [{ type: "start", seekMs, nowMs, at: 0 }]);
		expect(here(0).effects).toEqual([{ type: "play" }]);
		expect(stageOf(here(0).game)).toBe("lead");
		expect(stageOf(here(from(0)).game)).toBe("phrase");
		expect(here(11_000).effects[0]).toEqual({ type: "seek", ms: from(0) });
		expect(here(0, from(0)).effects[0]).toEqual({ type: "seek", ms: from(0) });
		expect(stageOf(here(0, from(0)).game)).toBe("phrase");
	});

	it("проверка и Next, пока фраза звучит", () => {
		const marked = run(two, [
			START,
			frame(from(0)),
			fill("red cats"),
			key("check"),
		]);
		expect(marked.game.stage).toMatchObject({ kind: "marked", playing: true });
		const stopped = run(two, [frame(end(0))], marked.game);
		expect(stopped.effects).toEqual([{ type: "pause" }]);
		expect(stopped.game.stage).toMatchObject({ playing: false });
		const next = run(two, [key("next", 10_500)], marked.game);
		expect(kinds(next.effects)).toEqual(["record", "play"]);
		expect(stageOf(next.game)).toBe("lead");
	});

	it("отвеченная фраза ещё звучит — текста повтора нет", () => {
		const events = [START, frame(from(0)), fill("red cats"), key("check")];
		const { game } = run(two, [...events, key("next", 10_500), frame(10_600)]);
		expect(stageOf(game)).toBe("lead");
	});

	it("кадр перескочил начало фразы — отматываем", () => {
		const late = run(two, [START, frame(11_000)]);
		expect(stageOf(late.game)).toBe("phrase");
		expect(late.effects.slice(2)).toEqual([
			{ type: "seek", ms: from(0) },
			{ type: "play" },
		]);
	});

	it("второй start ничего не делает", () =>
		expect(run(two, [START], run(two, typing).game).effects).toEqual([]));
});

describe("стык", () => {
	const deck = deckOf([
		cue(0, 1000, 2000, "red cats"),
		cue(1, 2000, 3000, "blue dogs"),
	]);
	const marked = run(deck, [
		{ ...START, seekMs: 700 } as GameEvent,
		frame(2000),
		fill("red cats"),
		key("check"),
	]).game;
	it("сразу фраза, без перемотки", () => {
		const next = run(deck, [key("next", 2030)], marked);
		expect(kinds(next.effects)).toEqual(["record", "play"]);
		expect(next.game.stage).toMatchObject({
			kind: "phrase",
			turn: { index: 1 },
		});
	});
	it("ровно 150 мс — без перемотки, больше — с перемоткой", () => {
		expect(kinds(run(deck, [key("next", 2150)], marked).effects)).not.toContain(
			"seek",
		);
		expect(run(deck, [key("next", 2151)], marked).effects).toContainEqual({
			type: "seek",
			ms: 2000,
		});
	});
});

describe("перемотка", () => {
	it("старый кадр паузу не ставит, кадр цели принимается", () => {
		const again = run(two, [...typing, key("again", end(0), 100)]);
		const stale = run(two, [frame(end(0), 110)], again.game);
		expect(stale.effects).toEqual([]);
		expect(stale.game).toBe(again.game);
		const landed = run(two, [frame(from(0) - 33, 150)], stale.game);
		expect(landed.game.stage).toMatchObject({ kind: "phrase", seek: null });
		expect(kinds(run(two, [frame(end(0), 160)], landed.game).effects)).toEqual([
			"pause",
		]);
	});
	it("короткая фраза: старый кадр ближе 250 мс, но не раньше конца", () => {
		const deck = deckOf([
			cue(0, 0, 1000, "red"),
			cue(1, 1000, 1200, "blue"),
			cue(2, 1200, 3000, "green"),
		]);
		const game = run(deck, [
			{ ...START, seekMs: 0 } as GameEvent,
			frame(1000),
			fill("red"),
			key("check"),
			key("next", 1000),
			frame(1210),
			key("again", 1210, 100),
		]).game;
		expect(run(deck, [frame(1210, 110)], game).effects).toEqual([]);
	});
	it("через секунду принимается любой кадр", () => {
		const game = run(two, [...typing, key("again", end(0), 100)]).game;
		expect(run(two, [frame(end(0), 1099)], game).effects).toEqual([]);
		expect(run(two, [frame(end(0), 1100)], game).effects).toEqual([
			{ type: "pause" },
		]);
	});
	it("в проигрыше старый кадр фразу не начинает", () => {
		const game = run(two, [START]).game;
		expect(run(two, [frame(50_000, 10)], game).game).toBe(game);
		expect(run(two, [frame(0, 20)], game).game.stage).toMatchObject({
			kind: "lead",
			seek: null,
		});
	});
});

describe("повторы", () => {
	const texts = ["red cats", "blue dogs", "Red cats!", "green mice"];
	const deck = song(texts);
	const upTo = [START, ...round(0, "red cats"), ...round(1, "blue dogs")];

	it("засчитанная звучит с текстом, без паузы и записи", () => {
		const game = run(deck, upTo).game;
		expect(game.stage).toMatchObject({ kind: "lead", target: 3 });
		const pass = run(deck, [frame(30_000)], game);
		expect(pass.game.stage).toMatchObject({ kind: "passing", index: 2 });
		const past = run(deck, [frame(32_000)], pass.game);
		expect(stageOf(past.game)).toBe("lead");
		expect([...pass.effects, ...past.effects]).toEqual([]);
		expect(stageOf(run(deck, [frame(from(3))], pass.game).game)).toBe("phrase");
	});
	it("с ошибкой — спрашивается снова", () => {
		const events = [START, ...round(0, "red dogs"), ...round(1, "blue dogs")];
		expect(run(deck, events).game.stage).toMatchObject({ target: 2 });
	});
	it("ошибка на повторе снимает зачёт", () => {
		const typed = song(texts, { repeats: "type" });
		const { game } = run(typed, [...upTo, ...round(2, "red dogs")]);
		expect([...game.known]).toEqual(["blue dogs"]);
	});
	it("Type — спрашивается всегда", () => {
		const typed = song(texts, { repeats: "type" });
		expect(run(typed, upTo).game.stage).toMatchObject({ target: 2 });
	});
	it("засчитанные в прошлый раз", () => {
		const { game } = run(deck, [START], createGame(["red cats"]));
		expect(game.stage).toMatchObject({ target: 1 });
	});
	it("междометие звучит с текстом", () => {
		const { game } = run(song(["Oh, ooh", "red cats"]), [START, frame(10_500)]);
		expect(game.stage).toMatchObject({ kind: "passing", index: 0, target: 1 });
	});
});

describe("второй круг", () => {
	const missed: GameEvent = { type: "practiceMissed", at: 0 };
	const first = run(two, [
		START,
		...round(0, "red dogs"),
		...round(1, "blue cats"),
	]);
	it("список ошибок в итогах", () => {
		expect(summaryOf(first.game).missed).toEqual([0, 1]);
		expect(first.effects.at(-1)).toMatchObject({
			type: "finished",
			mode: "clip",
			round: 0,
		});
	});
	it("до полного исправления", () => {
		const second = run(
			two,
			[
				missed,
				frame(end(0)),
				...say(0, "red cats"),
				frame(end(1)),
				...say(1, "no"),
			],
			first.game,
		);
		expect(second.effects[0]).toEqual({ type: "seek", ms: from(0) });
		expect(second.effects).toContainEqual({ type: "seek", ms: from(1) });
		expect(second.effects.at(-1)).toMatchObject({ mode: "missed" });
		expect(summaryOf(second.game).missed).toEqual([1]);
		const third = run(
			two,
			[missed, frame(end(1)), ...say(1, "blue dogs")],
			second.game,
		);
		expect(summaryOf(third.game).missed).toEqual([]);
		expect([...third.game.known].sort()).toEqual(["blue dogs", "red cats"]);
		expect(run(two, [missed], third.game).effects).toEqual([]);
	});
	it("исправленной на повторе в списке нет", () => {
		const deck = song(["red cats", "red cats"]);
		const events = [START, ...round(0, "no"), ...round(1, "red cats")];
		expect(summaryOf(run(deck, events).game).missed).toEqual([]);
	});
	it("следующая ошибка далеко впереди — перематываем, проигрыша нет", () => {
		const game = run(two, [missed, fill("red cats"), key("check")], first.game);
		const next = run(two, [key("next", 10_500)], game.game);
		expect(next.effects).toContainEqual({ type: "seek", ms: from(1) });
		expect(stageOf(next.game)).toBe("phrase");
	});
	it("вне итогов не начинается", () =>
		expect(run(two, [missed], run(two, typing).game).effects).toEqual([]));
});

describe("круги по 20", () => {
	const deck = song(Array.from({ length: 45 }, (_, i) => `line w${i}`));
	const nextRound: GameEvent = { type: "nextRound", at: 0 };
	const lines = (a: number, b: number) =>
		Array.from({ length: b - a }, (_, i) => a + i).flatMap((k) =>
			round(k, `line w${k}`),
		);
	const first = run(deck, [START, ...lines(0, 20)]).game;
	it("итоги после 20, третий круг последний", () => {
		expect(summaryOf(first).phrases).toBe(20);
		const begun = run(deck, [nextRound], first);
		expect(begun.effects[0]).toEqual({ type: "seek", ms: from(20) });
		const second = run(deck, lines(20, 40), begun.game).game;
		expect(summaryOf(second).phrases).toBe(20);
		const third = run(deck, [nextRound, ...lines(40, 45)], second).game;
		expect(summaryOf(third).phrases).toBe(5);
		expect(third.round).toBe(2);
		expect(run(deck, [nextRound], third).effects).toEqual([]);
	});
	it("после второго круга ошибок", () => {
		const { game } = run(deck, [
			START,
			...round(0, "no"),
			...lines(1, 20),
			{ type: "practiceMissed", at: 0 },
			frame(end(0)),
			...say(0, "line w0"),
			nextRound,
		]);
		expect(game).toMatchObject({ mode: "clip", round: 1, answers: [] });
		expect(turnOf(game).index).toBe(20);
	});
	const knowing = (from: number, to = 45) => ({
		...first,
		known: new Set(deck.phrases.slice(from, to).map((p) => p.key)),
	});
	it("всё засчитано — остаёмся в итогах", () => {
		const game = knowing(0);
		expect(nextRoundOf(game, deck)).toBeNull();
		const result = run(deck, [nextRound], game);
		expect(result.game).toBe(game);
		expect(result.effects).toEqual([]);
	});
	it("круг, где спрашивать нечего, пропускается", () => {
		const game = knowing(20, 40);
		expect(nextRoundOf(game, deck)).toBe(2);
		const { game: next } = run(deck, [nextRound], game);
		expect(next.round).toBe(2);
		expect(turnOf(next).index).toBe(40);
	});
	it("roundLines: повторы, засчитанные, междометия, Type", () => {
		const texts = ["red cats", "oh yeah", "red cats", "blue dogs"];
		const play = song(texts);
		expect(roundLines(createGame(), play, 0)).toBe(2);
		expect(roundLines(createGame(["red cats"]), play, 0)).toBe(1);
		const type = song(texts, { repeats: "type" });
		expect(roundLines(createGame(["red cats"]), type, 0)).toBe(3);
		expect(roundLines(createGame(), play, 1)).toBe(0);
	});
	it("305 фраз: 16 кругов, каждая спрошена один раз", () => {
		const text = (k: number) => `line w${k}`;
		const long = buildDeck({
			cues: Array.from({ length: 305 }, (_, k) =>
				cue(k, k * 2000, k * 2000 + 1500, text(k)),
			),
			repeats: "play",
			level: "all",
			asr: false,
		});
		expect(long.rounds).toHaveLength(16);
		let { game } = run(long, [START]);
		const asked: number[] = [];
		const sizes: number[] = [];
		for (let guard = 0; guard < 2000; guard++) {
			if (game.stage.kind === "finished") {
				sizes.push(game.stage.summary.phrases);
				if (nextRoundOf(game, long) === null) break;
				game = run(long, [nextRound], game).game;
				continue;
			}
			if (game.stage.kind === "lead") {
				const { fromMs } = long.phrases[game.stage.target] as {
					fromMs: number;
				};
				game = run(long, [frame(fromMs)], game).game;
				continue;
			}
			const k = turnOf(game).index;
			asked.push(k);
			const now = k * 2000 + 1400;
			const events = [fill(text(k)), key("check", now), key("next", now)];
			game = run(long, events, game).game;
		}
		expect(sizes).toEqual([...Array(15).fill(20), 5]);
		expect(asked).toEqual(Array.from({ length: 305 }, (_, k) => k));
	});
	it("вне итогов не начинается", () =>
		expect(run(deck, [nextRound], run(deck, typing).game).effects).toEqual([]));
});

describe("Skip", () => {
	const lead = run(two, [START, frame(0)]).game;
	it("больше 3 с — да, ровно 3 — нет", () => {
		expect(canSkip(lead, two, from(0) - 3001)).toBe(true);
		expect(canSkip(lead, two, from(0) - 3000)).toBe(false);
		const skipped = run(two, [key("skip", 1000)], lead);
		expect(stageOf(skipped.game)).toBe("phrase");
		expect(skipped.effects).toEqual([
			{ type: "seek", ms: from(0) },
			{ type: "play" },
		]);
		expect(run(two, [key("skip", from(0) - 10)], lead).effects).toEqual([]);
	});
	it("во время повтора — да", () => {
		const deck = song(["Oh", "red cats"]);
		const game = run(deck, [START, frame(10_500)]).game;
		expect(stageOf(game)).toBe("passing");
		expect(stageOf(run(deck, [key("skip", 10_500)], game).game)).toBe("phrase");
	});
	it("пока идёт перемотка и вне проигрыша — нет", () => {
		expect(canSkip(run(two, [START]).game, two, 0)).toBe(false);
		expect(canSkip(run(two, typing).game, two, 0)).toBe(false);
	});
});

describe("реклама", () => {
	const passingDeck = song(["Oh", "red cats"]);
	const cases: [string, Deck, GameEvent[]][] = [
		["start", two, []],
		["lead", two, [START, frame(0)]],
		["passing", passingDeck, [START, frame(10_500)]],
		["phrase", two, [START, frame(from(0)), fill("red")]],
		["typing", two, [...typing, fill("red")]],
		["marked", two, markedBad],
		[
			"finished",
			two,
			[START, ...round(0, "red cats"), ...round(1, "blue dogs")],
		],
	];
	it.each(cases)("%s: игра стоит и возвращается", (kind, deck, events) => {
		const game = run(deck, events).game;
		expect(stageOf(game)).toBe(kind);
		const on = run(deck, [ad(true)], game);
		expect(on.effects).toEqual([]);
		const during = run(
			deck,
			[
				frame(99_000),
				START,
				box(0, "x"),
				key("again"),
				key("check"),
				key("next"),
				{ type: "external" },
				ad(true),
			],
			on.game,
		);
		expect(during.game).toBe(on.game);
		expect(during.effects).toEqual([]);
		const off = run(deck, [ad(false)], on.game);
		expect(stageOf(off.game)).toBe(kind);
		const expected: Record<string, string[]> = {
			start: [],
			lead: ["play"],
			passing: ["play"],
			phrase: ["seek", "play"],
		};
		expect(kinds(off.effects)).toEqual(expected[kind] ?? ["pause"]);
	});
	it("незавершённая перемотка повторяется", () => {
		const back = run(two, [START, ad(true), ad(false)]);
		expect(back.effects.slice(2)).toEqual([
			{ type: "seek", ms: 0 },
			{ type: "play" },
		]);
		expect(back.game.stage).toMatchObject({ seek: { at: 5 } });
	});
	it("медленная фраза: скорость снята и вернулась, клетки и повторы целы", () => {
		const slow = run(two, [...typing, fill("red"), key("slower", end(0))]).game;
		const on = run(two, [ad(true)], slow);
		expect(on.effects).toEqual([{ type: "rate", slow: false }]);
		const off = run(two, [ad(false)], on.game);
		expect(off.effects).toEqual([
			{ type: "rate", slow: true },
			{ type: "seek", ms: from(0) },
			{ type: "play" },
		]);
		expect(turnOf(off.game)).toEqual(turnOf(slow));
		expect(turnOf(off.game)).toMatchObject({ replays: 1, boxes: ["red", ""] });
	});
	it("звучавшая проверенная — на паузе", () => {
		const { game } = run(two, [
			...markedBad,
			key("slower"),
			ad(true),
			ad(false),
		]);
		expect(game.stage).toMatchObject({
			playing: false,
			slow: false,
			seek: null,
		});
	});
	it("конец рекламы без рекламы — ничего", () =>
		expect(run(two, [ad(false)], run(two, typing).game).effects).toEqual([]));
});

describe("«I was right»", () => {
	const right: GameEvent = { type: "iWasRight" };
	const asr = song(["red cats", "blue dogs"], { asr: true });
	it("засчитывает; пишется один раз, на Next", () => {
		const forgiven = run(asr, [...markedBad, right]);
		expect(kinds(forgiven.effects)).not.toContain("record");
		const { game, effects } = run(asr, [key("next", end(0))], forgiven.game);
		expect(kinds(effects).filter((k) => k === "record")).toHaveLength(1);
		expect(game.answers[0]).toMatchObject({
			right: true,
			forgiven: true,
			correct: 2,
		});
		expect([...game.known]).toEqual(["red cats"]);
	});
	it("второе нажатие снимает", () => {
		const { game } = run(asr, [
			...markedBad,
			right,
			right,
			key("next", end(0)),
		]);
		expect(game.answers[0]).toMatchObject({ right: false, forgiven: false });
	});
	it("нет у людей, после Show Me и без ошибок", () => {
		const can = (deck: Deck, events: GameEvent[]) =>
			canPassAsRight(run(deck, events).game, deck);
		expect(can(asr, markedBad)).toBe(true);
		expect(can(asr, [...markedBad, right])).toBe(true);
		expect(can(two, markedBad)).toBe(false);
		expect(can(asr, typing)).toBe(false);
		expect(can(asr, [...typing, fill("red cats"), key("check")])).toBe(false);
		const shown: GameEvent[] = [{ type: "showMe" }, box(1, "x"), key("check")];
		expect(can(asr, [...typing, ...shown])).toBe(false);
		const { game } = run(two, markedBad);
		expect(run(two, [right], game).game).toBe(game);
	});
});

describe("подсказки", () => {
	const asr = song(["red cats", "blue dogs"], { asr: true });
	const answer = (events: GameEvent[]) =>
		run(asr, [...typing, ...events, key("check"), key("next", end(0))]).game
			.answers[0];
	it("буква строку не портит", () => {
		const { game, effects } = run(two, [...typing, { type: "letter" }]);
		expect(turnOf(game)).toMatchObject({ boxes: ["r", ""], letters: 1 });
		expect(effects.at(-1)).toEqual({ type: "focus", box: 0 });
		expect(answer([{ type: "letter" }, fill("red cats")])?.right).toBe(true);
	});
	it("слово портит, даже без ошибок", () => {
		const { game } = run(two, [...typing, { type: "word" }]);
		expect(turnOf(game)).toMatchObject({ boxes: ["red", ""], wordGiven: true });
		expect(answer([{ type: "word" }, box(1, "cats")])).toMatchObject({
			right: false,
			kind: "help",
			ms: 0,
		});
	});
	it("«I was right» слово не отменяет", () =>
		expect(
			run(asr, [
				...typing,
				{ type: "word" },
				key("check"),
				{ type: "iWasRight" },
				key("next", end(0)),
			]).game.answers[0],
		).toMatchObject({ right: false, forgiven: true }));
	it("Show Me показывает, но не засчитывает", () => {
		const { game } = run(two, [...typing, { type: "showMe" }]);
		expect(stageOf(game)).toBe("typing");
		expect(turnOf(game)).toMatchObject({
			boxes: ["red", "cats"],
			revealed: true,
		});
		expect(answer([{ type: "showMe" }])).toMatchObject({
			right: false,
			correct: 0,
		});
	});
	it("What It Means на зачёт не влияет", () => {
		expect(
			turnOf(run(two, [...typing, { type: "meaning" }]).game).meaning,
		).toBe(true);
		expect(answer([{ type: "meaning" }, fill("red cats")])).toMatchObject({
			right: true,
			kind: "right",
		});
	});
	it("всё верно — давать нечего", () => {
		const game = run(two, [...typing, fill("red cats")]).game;
		expect(run(two, [{ type: "letter" }], game).game).toBe(game);
		expect(run(two, [{ type: "word" }], game).game).toBe(game);
	});
	it("новая фраза — без прежних подсказок", () => {
		const events: GameEvent[] = [
			...typing,
			{ type: "word" },
			key("again", end(0)),
			key("check"),
			key("next", end(0)),
			frame(from(1)),
		];
		expect(turnOf(run(two, events).game)).toMatchObject({
			index: 1,
			replays: 0,
			wordGiven: false,
			boxes: ["", ""],
		});
	});
	it("после проверки подсказок нет", () => {
		const game = run(two, markedBad).game;
		for (const type of ["letter", "word", "meaning", "showMe"] as const)
			expect(run(two, [{ type }], game).game).toBe(game);
	});
});

describe("уровни и клетки", () => {
	const deck = song(["the house is big"], { level: "half" });
	const game = run(deck, typing).game;
	it("открытые клетки заполнены, setBox и fill их не трогают", () => {
		expect(turnOf(game)).toMatchObject({
			asked: [1, 3],
			boxes: ["the", "", "is", ""],
		});
		expect(run(deck, [box(0, "x")], game).game).toBe(game);
		const filled = run(deck, [fill("house big")], game);
		expect(turnOf(filled.game).boxes).toEqual(["the", "house", "is", "big"]);
		expect(filled.effects).toEqual([{ type: "focus", box: 3 }]);
	});
	it("точность — по спрошенным", () => {
		const done = run(deck, say(0, "house small"), game).game;
		expect(summaryOf(done).accuracy).toBe(0.5);
	});
	it("fillBoxes: с середины, лишнее отброшено, пусто — без изменений", () => {
		const asked = [0, 1, 2, 3];
		const empty = ["", "", "", ""];
		expect(fillBoxes(empty, asked, 1, ["a"])).toEqual({
			boxes: ["", "a", "", ""],
			focus: 2,
		});
		expect(fillBoxes(empty, asked, 2, ["a", "b", "c"])).toEqual({
			boxes: ["", "", "a", "b"],
			focus: 3,
		});
		expect(fillBoxes(empty, asked, 1, [])).toEqual({ boxes: empty, focus: 1 });
	});
	it("fillBoxes с `stay` (набор IME, Я9c): фокус на последнем слове, лишнее — в последнюю клетку", () => {
		const asked = [0, 1, 2, 3];
		const empty = ["", "", "", ""];
		expect(
			fillBoxes(empty, asked, 0, ["日本語", "を", "勉強", "し"], true),
		).toEqual({
			boxes: ["日本語", "を", "勉強", "し"],
			focus: 3,
		});
		expect(fillBoxes(empty, asked, 1, ["を", "勉強"], true)).toEqual({
			boxes: ["", "を", "勉強", ""],
			focus: 2,
		});
		expect(
			fillBoxes(empty, asked, 2, ["勉強", "して", "います"], true),
		).toEqual({
			boxes: ["", "", "勉強", "しています"],
			focus: 3,
		});
	});
	it("пустой ответ и пробелы не проверяются", () => {
		expect(run(deck, [key("check")], game).game).toBe(game);
		const spaces = run(deck, [box(1, "   ")], game).game;
		expect(run(deck, [key("check")], spaces).game).toBe(spaces);
	});
	it("после проверки клетки не меняются, второй раз не пишется", () => {
		const marked = run(two, markedBad).game;
		for (const event of [box(0, "x"), fill("x"), key("check")])
			expect(run(two, [event], marked).game).toBe(marked);
		const next = run(two, [key("next", end(0))], marked).game;
		expect(run(two, [key("next", end(0))], next).effects).toEqual([]);
	});
	it("Next до проверки ничего не пишет", () =>
		expect(run(two, [key("next")], run(two, typing).game).effects).toEqual([]));
});

describe("конец", () => {
	it("после последней спрошенной — сразу итоги, хвост не играется", () => {
		const deck = song(["red cats", "Oh", "red cats"]);
		const { game, effects } = run(deck, [START, ...round(0, "red cats")]);
		expect(stageOf(game)).toBe("finished");
		expect(kinds(effects).slice(-3)).toEqual(["record", "pause", "finished"]);
	});
	it("спрашивать нечего — сразу итоги", () => {
		expect(stageOf(run(song(["Oh"]), [START]).game)).toBe("finished");
		expect(stageOf(run(song([]), [START]).game)).toBe("finished");
	});
	it("последняя фраза встаёт за 0,3 с до конца видео", () => {
		const deck = song(["red cats"], {}, 12_000);
		const { effects } = run(deck, [START, frame(from(0)), frame(11_700)]);
		expect(effects.at(-1)).toEqual({ type: "pause" });
	});
});

describe("чужое управление, Again и скорость", () => {
	const external: GameEvent = { type: "external" };
	it("видео запустили, когда оно должно стоять", () => {
		for (const events of [
			typing,
			markedBad,
			[START, ...round(0, "red cats"), ...round(1, "blue dogs")],
		])
			expect(run(two, [external], run(two, events).game).effects).toEqual([
				{ type: "pause" },
			]);
	});
	it("когда играет — не мешаем", () => {
		for (const events of [
			[],
			[START],
			[START, frame(from(0))],
			[...markedBad, key("again")],
		])
			expect(run(two, [external], run(two, events).game).effects).toEqual([]);
	});
	it("Again в проигрыше снимает паузу", () => {
		const lead = run(two, [START, frame(0)]).game;
		expect(run(two, [key("again")], lead).effects).toEqual([{ type: "play" }]);
		expect(run(two, [key("slower")], lead).effects).toEqual([]);
		expect(run(two, [key("again")]).effects).toEqual([]);
	});
	it("Again и Slower на фразе", () => {
		const slow = run(two, [key("slower")], run(two, typing).game);
		expect(slow.effects).toEqual([
			{ type: "rate", slow: true },
			{ type: "seek", ms: from(0) },
			{ type: "play" },
		]);
		expect(turnOf(slow.game).replays).toBe(1);
		expect(kinds(run(two, [key("slower")], slow.game).effects)).toEqual([
			"seek",
			"play",
		]);
		const again = run(two, [key("again")], slow.game);
		expect(again.effects[0]).toEqual({ type: "rate", slow: false });
		expect(turnOf(again.game).replays).toBe(2);
		expect(run(two, [frame(end(0))], slow.game).effects).toEqual([
			{ type: "pause" },
			{ type: "rate", slow: false },
		]);
	});
	it("на проверенной повтор не считается, Next снимает скорость", () => {
		const slow = run(two, [...markedBad, key("slower")]);
		expect(slow.game.stage).toMatchObject({ playing: true, slow: true });
		expect(turnOf(slow.game).replays).toBe(0);
		const next = run(two, [key("next", end(0))], slow.game);
		expect(next.effects.slice(0, 2)).toEqual([
			expect.objectContaining({ type: "record" }),
			{ type: "rate", slow: false },
		]);
		expect(run(two, [frame(end(0))], slow.game).game.stage).toMatchObject({
			playing: false,
			slow: false,
		});
	});
});

describe("Stop", () => {
	const ended = [START, ...round(0, "red cats"), ...round(1, "no")];
	it.each<[string, GameEvent[]]>([
		["start", []],
		["lead", [START]],
		["phrase", [START, frame(from(0)), key("slower")]],
		["typing", typing],
		["marked", markedBad],
		["finished", ended],
		["suspended", [...typing, ad(true)]],
	])("%s: на старт, без записи", (kind, events) => {
		const { game } = run(two, events);
		expect(stageOf(game)).toBe(kind);
		const stopped = run(two, [STOP], game);
		expect(stopped.game).toEqual({ ...createGame(game.known) });
		expect(stopped.effects).toEqual([
			{ type: "pause" },
			{ type: "rate", slow: false },
		]);
	});
	it("из повтора тоже", () => {
		const deck = song(["Oh", "red cats"]);
		const game = run(deck, [START, frame(10_500)]).game;
		expect(stageOf(run(deck, [STOP], game).game)).toBe("start");
	});
	it("засчитанное остаётся", () => {
		const { game } = run(two, [START, ...round(0, "red cats"), STOP]);
		expect([...game.known]).toEqual(["red cats"]);
	});
});

describe("продолжение", () => {
	const resume = (
		to: "clip" | "missed" | "results",
		target: number | null,
	): GameEvent => ({ type: "resume", to, target, at: 0 });
	it("в клип и в ошибки — сразу фраза", () => {
		for (const to of ["clip", "missed"] as const) {
			const { game, effects } = run(two, [resume(to, 1)]);
			expect(effects).toEqual([
				{ type: "seek", ms: from(1) },
				{ type: "play" },
			]);
			expect(turnOf(game).index).toBe(1);
		}
	});
	it("к итогам — пауза, без «finished»", () => {
		const done = run(two, [START, ...round(0, "red no"), ...round(1, "no")]);
		const saved = { ...createGame(), answers: done.game.answers };
		const { game, effects } = run(two, [resume("results", null)], saved);
		expect(effects).toEqual([{ type: "pause" }]);
		expect(summaryOf(game)).toEqual(summaryOf(done.game));
	});
	it("только со старта", () => {
		const begun = run(two, typing).game;
		expect(run(two, [resume("clip", 1)], begun).game).toBe(begun);
	});
});

describe("убрать слово и строку", () => {
	const muteLine = (nowMs: number): GameEvent => ({
		type: "muteLine",
		nowMs,
		at: 0,
	});
	const muteWord = (word: number, nowMs = 0): GameEvent => ({
		type: "muteWord",
		word,
		nowMs,
		at: 0,
	});
	it("строка: без ответа к следующей, скорость прежняя", () => {
		for (const before of [typing, markedBad]) {
			const { game } = run(two, before);
			const result = run(two, [muteLine(end(0))], game);
			expect(result.effects[0]).toEqual({
				type: "mute",
				muted: { words: [], lines: ["red cats"] },
			});
			expect(kinds(result.effects)).not.toContain("record");
			expect(result.game.answers).toEqual([]);
			expect(result.game.stage).toMatchObject({ kind: "lead", target: 1 });
		}
		const slow = run(two, [...typing, key("slower")]).game;
		expect(run(two, [muteLine(end(0))], slow).effects).toContainEqual({
			type: "rate",
			slow: false,
		});
	});
	it("последняя строка — сразу итоги", () => {
		const { game } = run(two, [START, ...round(0, "red cats"), ...hear(1)]);
		const result = run(two, [muteLine(end(1))], game);
		expect(kinds(result.effects)).toEqual(["mute", "pause", "finished"]);
		expect(summaryOf(result.game).phrases).toBe(1);
	});
	it("повтор убранной строки звучит с текстом", () => {
		const deck = song(["red cats", "blue dogs", "red cats", "green birds"]);
		const { game } = run(deck, [
			...typing,
			muteLine(end(0)),
			...round(1, "blue dogs"),
			frame(from(2) + 400),
		]);
		expect(game.stage).toMatchObject({ kind: "passing", index: 2, target: 3 });
	});
	it("слово, пока пишут: остальные клетки целы", () => {
		const { game } = run(two, [...typing, fill("x cats"), muteWord(0)]);
		expect(turnOf(game)).toMatchObject({ asked: [1], boxes: ["red", "cats"] });
		expect(stageOf(game)).toBe("typing");
	});
	it("слово строки, где других нет, — мимо строки", () => {
		const deck = song(["brrr", "blue dogs"]);
		const { game } = run(deck, [...typing, muteWord(0, end(0))]);
		expect(game.stage).toMatchObject({ kind: "lead", target: 1 });
	});
	it("единственная клетка на Few — спросится другое слово", () => {
		const deck = song(["red cats", "blue dogs"], { level: "few" });
		const { game } = run(deck, typing);
		const [only = 0] = turnOf(game).asked;
		const after = turnOf(run(deck, [muteWord(only)], game).game);
		expect(after.asked).toEqual([1 - only]);
		expect(after.boxes[1 - only]).toBe("");
		expect(after.boxes[only]).not.toBe("");
	});
	it("на проверенной пересчитывается; спрашивать нечего — дальше без ответа", () => {
		const marked = run(two, markedBad).game;
		const fixed = run(two, [muteWord(1)], marked).game;
		expect(fixed.stage).toMatchObject({
			kind: "marked",
			result: { extra: [] },
		});
		const { effects } = run(two, [key("next", end(0))], fixed);
		expect(effects[0]).toMatchObject({
			type: "record",
			answer: { right: true, asked: 1, correct: 1 },
		});
		const few = song(["red cats", "blue dogs"], { level: "few" });
		const one = run(few, typing).game;
		const [only = 0] = turnOf(one).asked;
		const done = run(
			few,
			[box(only, "zzz"), key("check", end(0)), muteWord(only, end(0))],
			one,
		);
		expect(kinds(done.effects)).not.toContain("record");
		expect(done.game.stage).toMatchObject({ kind: "lead", target: 1 });
	});
	it("второй круг: убранные уходят из очереди и ошибок", () => {
		const deck = song(["brrr", "blue dogs", "brrr brrr", "green birds"]);
		const { game } = run(deck, [
			START,
			...round(0, "no"),
			...round(1, "no"),
			...round(2, "no"),
			...round(3, "green birds"),
			{ type: "practiceMissed", at: 0 },
		]);
		expect(game.queue).toEqual([0, 1, 2]);
		const after = run(deck, [muteWord(0, end(0))], game).game;
		expect(after.queue).toEqual([1]);
		expect(turnOf(after).index).toBe(1);
		const done = run(deck, [frame(end(1)), ...say(1, "blue dogs")], after).game;
		expect(summaryOf(done)).toMatchObject({ phrases: 1, missed: [] });
	});
	it("вне фразы и в рекламе — ничего", () => {
		const lead = run(two, [START]).game;
		expect(run(two, [muteLine(0)], lead).game).toBe(lead);
		const ads = run(two, [...typing, ad(true)]).game;
		expect(run(two, [muteLine(0), muteWord(0)], ads).game).toBe(ads);
	});
	it("«Start» берёт убранное из колоды, круги его не считают", () => {
		const muted = { words: ["red"], lines: ["blue dogs"] };
		const deck = buildDeck({
			cues: ["red cats", "blue dogs", "green birds"].map((text, k) =>
				cue(k, (k + 1) * 10_000, (k + 1) * 10_000 + 2000, text),
			),
			muted,
			repeats: "play",
			level: "all",
			asr: false,
		});
		const { game } = run(deck, [START, ...hear(0)]);
		expect(turnOf(game)).toMatchObject({ asked: [1], boxes: ["red", ""] });
		expect(roundLines(game, deck, 0)).toBe(2);
	});
});

describe("клип доигрывает под итогами", () => {
	const ending = (durationMs?: number, count = 2) =>
		buildDeck({
			cues: Array.from({ length: count }, (_, k) =>
				cue(k, (k + 1) * 10_000, (k + 1) * 10_000 + 2000, `line w${k}`),
			),
			...(durationMs && { durationMs }),
			repeats: "play",
			level: "all",
			asr: false,
		});
	const all = (deck: Deck) =>
		run(deck, [START, ...round(0, "line w0"), ...round(1, "line w1")]);
	it("после последней строки — play; за 0,3 с до конца — пауза", () => {
		const deck = ending(40_000);
		const { game, effects } = all(deck);
		expect(game.stage).toMatchObject({ kind: "finished", outro: true });
		expect(kinds(effects).slice(-2)).toEqual(["play", "finished"]);
		expect(run(deck, [frame(39_600)], game).effects).toEqual([]);
		expect(run(deck, [frame(39_700)], game).effects).toEqual([
			{ type: "pause" },
		]);
		expect(run(deck, [{ type: "external" }], game).effects).toEqual([]);
	});
	it("строка кончилась вместе с видео — пауза", () => {
		const deck = ending(22_400);
		expect(kinds(all(deck).effects).slice(-2)).toEqual(["pause", "finished"]);
	});
	it("длины не знаем, впереди круг или второй проход — пауза", () => {
		expect(all(ending()).game.stage).toMatchObject({ outro: false });
		const long = ending(900_000, 45);
		const events = Array.from({ length: 20 }, (_, k) => round(k, `line w${k}`));
		expect(run(long, [START, ...events.flat()]).game.stage).toMatchObject({
			kind: "finished",
			outro: false,
		});
		const deck = ending(40_000);
		const missed = run(deck, [
			START,
			...round(0, "no"),
			...round(1, "line w1"),
			{ type: "practiceMissed", at: 0 },
			frame(end(0)),
			...say(0, "line w0"),
		]);
		expect(missed.game.stage).toMatchObject({ kind: "finished", outro: false });
	});
	it("реклама: после неё играет дальше", () => {
		const deck = ending(40_000);
		const { game } = all(deck);
		expect(run(deck, [ad(true), ad(false)], game).effects).toEqual([
			{ type: "play" },
		]);
	});
});

describe("ползунок", () => {
	const texts = Array.from({ length: 5 }, (_, k) => `line w${k}`);
	const deck = song(texts);
	const jump = (ms: number): GameEvent => ({ type: "jump", ms, at: 0 });
	const begun = run(deck, [START, ...round(0, "line w0"), ...hear(1)]).game;

	it("вперёд: пропущенного нет ни в ответах, ни в ошибках", () => {
		const { game, effects } = run(deck, [jump(37_000)], begun);
		expect(game.stage).toMatchObject({ kind: "lead", target: 3 });
		expect(kinds(effects)).toEqual(["play", "moved"]);
		const done = run(
			deck,
			[...round(3, "line w3"), ...round(4, "line w4")],
			game,
		).game;
		expect(summaryOf(done)).toMatchObject({ phrases: 3, missed: [] });
		expect(isComplete(done, deck)).toBe(false);
	});
	it("в середину строки — с её начала", () => {
		const { game, effects } = run(deck, [jump(41_000)], begun);
		expect(effects[0]).toEqual({ type: "seek", ms: from(3) });
		expect(turnOf(game).index).toBe(3);
	});
	it("в пределах строки — ещё раз, набранное цело", () => {
		const typed = run(deck, [fill("line")], begun).game;
		const { game, effects } = run(deck, [jump(21_000)], typed);
		expect(effects[0]).toEqual({ type: "seek", ms: from(1) });
		expect(turnOf(game)).toMatchObject({ index: 1, boxes: ["line", ""] });
	});
	it("назад: отвеченное звучит с текстом, дальше — прежняя строка", () => {
		const { game } = run(deck, [jump(9000)], begun);
		expect(game.stage).toMatchObject({ kind: "lead", target: 1 });
		expect(run(deck, [frame(10_500)], game).game.stage).toMatchObject({
			kind: "passing",
			index: 0,
		});
	});
	it("назад после пропуска: пропущенное спросится, потом всё по порядку", () => {
		const ahead = run(deck, [jump(37_000), ...round(3, "line w3")], begun).game;
		const back = run(
			deck,
			[jump(15_000), ...round(1, "line w1"), ...round(2, "line w2")],
			ahead,
		).game;
		expect(back.stage).toMatchObject({ kind: "lead", target: 4 });
		const done = run(deck, round(4, "line w4"), back).game;
		expect(isComplete(done, deck)).toBe(true);
		expect(summaryOf(done).phrases).toBe(5);
	});
	it("проверенная без «Next» записывается", () => {
		const marked = run(deck, [fill("line w1"), key("check", end(1))], begun);
		const { game, effects } = run(deck, [jump(37_000)], marked.game);
		expect(effects[0]).toMatchObject({ type: "record", answer: { index: 1 } });
		expect(game.answers).toHaveLength(2);
	});
	it("медленно — скорость возвращается", () => {
		const slow = run(deck, [key("slower")], begun).game;
		expect(run(deck, [jump(37_000)], slow).effects[0]).toEqual({
			type: "rate",
			slow: false,
		});
	});
	it("за последнюю — сразу итоги", () => {
		const { game, effects } = run(deck, [jump(60_000)], begun);
		expect(summaryOf(game).phrases).toBe(1);
		expect(kinds(effects)).toEqual(["pause", "finished", "moved"]);
	});
	it("в проигрыше и на повторе — тоже", () => {
		const lead = run(deck, [START]).game;
		expect(run(deck, [jump(27_000)], lead).game.stage).toMatchObject({
			kind: "lead",
			target: 2,
		});
		const pass = run(deck, [jump(9000), frame(10_500)], begun).game;
		expect(pass.stage.kind).toBe("passing");
		expect(run(deck, [jump(37_000)], pass).game.stage).toMatchObject({
			target: 3,
		});
	});
	it("другой круг — игра идёт в нём, потом «Next» к следующему", () => {
		const long = song(Array.from({ length: 45 }, (_, k) => `line w${k}`));
		const { game } = run(long, [
			START,
			...round(0, "line w0"),
			jump(from(39) - 5000),
		]);
		expect(game).toMatchObject({ round: 1, stage: { target: 39 } });
		const done = run(long, round(39, "line w39"), game).game;
		expect(summaryOf(done).phrases).toBe(2);
		expect(nextRoundOf(done, long)).toBe(2);
		const back = run(long, [jump(from(1) - 5000)], game).game;
		expect(back).toMatchObject({ round: 0, stage: { target: 1 } });
	});
	it("во втором проходе, итогах, рекламе и до старта — ничего", () => {
		const two = song(["red cats", "blue dogs"]);
		const missed = run(two, [
			START,
			...round(0, "no"),
			...round(1, "blue dogs"),
			{ type: "practiceMissed", at: 0 },
		]).game;
		const ended = run(two, [START, ...round(0, "a"), ...round(1, "a")]).game;
		const ads = run(deck, [ad(true)], begun).game;
		for (const game of [missed, ended, ads, createGame()])
			expect(run(two, [jump(20_000)], game).game).toBe(game);
	});
});
