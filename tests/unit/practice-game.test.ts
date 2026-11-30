import { describe, expect, it } from "vitest";
import type { Cue } from "../../src/core/cues";
import {
	canPassAsRight,
	canSkip,
	createGame,
	type Deck,
	fillBoxes,
	type Game,
	type GameEffect,
	type GameEvent,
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
	it("всё засчитано — сразу итоги", () => {
		const known = deck.phrases.map((p) => p.key);
		expect(
			stageOf(run(deck, [nextRound], { ...first, known: new Set(known) }).game),
		).toBe("finished");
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
			perfect: true,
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
		expect(answer([{ type: "meaning" }, fill("red cats")])?.right).toBe(true);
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
