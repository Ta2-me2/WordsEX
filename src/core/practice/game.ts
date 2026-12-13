import { blanks, type Level } from "./blanks";
import {
	compared,
	type Fill,
	giveLetter,
	giveWord,
	markAnswer,
	mistakes,
	type Result,
} from "./marking";
import {
	END_GUARD_MS,
	firstAt,
	type Phrase,
	type Repeats,
	type Round,
} from "./phrases";
import { addTo, askableOf, isSilent, type Muted, NO_MUTED } from "./sounds";
import { type Answer, answerOf, type Summary, summarize } from "./stats";

// Ход диктанта (F16): состояние + событие → состояние и эффекты, как в `navigation.ts`.

/** До фразы дольше этого — можно «Skip». */
export const SKIP_MS = 3000;
/** Опоздание к началу фразы, после которого отматываем к нему. */
export const LATE_MS = 150;
/** Запас вокруг цели перемотки, в который должен попасть кадр. */
export const ARRIVE_MS = 250;
/** Дольше кадр цели не ждём: перемотку могли перебить. */
export const ARRIVE_WAIT_MS = 1000;

/** Фразы и настройки; на «Start» замораживаются. */
export interface Deck {
	phrases: readonly Phrase[];
	rounds: readonly Round[];
	repeats: Repeats;
	level: Level;
	asr: boolean;
	/** Что убрано на этом видео к «Start»; дальше — в игре. */
	muted?: Muted;
	/** Нет — конца видео не знаем, и после итогов клип не доигрывается. */
	durationMs?: number;
}

/**
 * Своя перемотка, чей кадр ещё не пришёл. Кадр цели — раньше `limit`: у короткой фразы старый
 * кадр из её конца ближе `ARRIVE_MS` к цели и сразу поставил бы паузу.
 */
export interface Seek {
	ms: number;
	at: number;
	limit: number;
}

/** Фраза, которую пишут. Клетка — на каждое слово, у неспрошенных в ней само слово. */
export interface Turn {
	index: number;
	asked: readonly number[];
	boxes: readonly string[];
	replays: number;
	letters: number;
	wordGiven: boolean;
	meaning: boolean;
	revealed: boolean;
}

interface Lead {
	kind: "lead";
	target: number;
	/** Фраза, после которой клип идёт к `target`. */
	after: number;
	seek: Seek | null;
}
interface Passing {
	kind: "passing";
	target: number;
	after: number;
	index: number;
}
interface Sounding {
	kind: "phrase";
	turn: Turn;
	seek: Seek | null;
	slow: boolean;
}
interface Typing {
	kind: "typing";
	turn: Turn;
}
interface Marked {
	kind: "marked";
	turn: Turn;
	result: Result;
	forgiven: boolean;
	spentMs: number;
	playing: boolean;
	seek: Seek | null;
	slow: boolean;
}

export type ActiveStage =
	| { kind: "start" }
	| Lead
	| Passing
	| Sounding
	| Typing
	| Marked
	/** `outro` — клип доигрывает под итогами. */
	| { kind: "finished"; summary: Summary; outro: boolean };

/** `suspended` — реклама: после неё игра возвращается в `back`. */
export type Stage = ActiveStage | { kind: "suspended"; back: ActiveStage };

export interface Game {
	stage: Stage;
	round: number;
	mode: "clip" | "missed";
	/** Что осталось во втором круге. */
	queue: readonly number[];
	/** Засчитанные строки. */
	known: ReadonlySet<string>;
	/** Ответы этого круга или этого прохода по ошибкам. */
	answers: readonly Answer[];
	/** Убранные слова и строки. */
	muted: Muted;
	/** Строки клипа, на которые в этом проходе уже ответили. */
	done: ReadonlySet<number>;
	/** После какой строки идёт клип; начало — −1. */
	after: number;
}

export type GameEffect =
	| { type: "seek"; ms: number }
	| { type: "play" }
	| { type: "pause" }
	/** `false` — скорость пользователя. */
	| { type: "rate"; slow: boolean }
	| { type: "focus"; box: number }
	| { type: "record"; answer: Answer }
	| { type: "mute"; muted: Muted }
	/** Ползунок увёл в другое место. */
	| { type: "moved" }
	| {
			type: "finished";
			mode: Game["mode"];
			round: number;
			summary: Summary;
	  };

/** `at` — часы страницы, `nowMs` и `ms` — время видео. */
export type GameEvent =
	| { type: "start"; seekMs: number | null; nowMs: number; at: number }
	/** Прошлый проход; `target` и игру готовит `resumeOf`. */
	| {
			type: "resume";
			to: "clip" | "missed" | "results";
			target: number | null;
			at: number;
	  }
	/** Ползунок отпустили здесь. */
	| { type: "jump"; ms: number; at: number }
	| { type: "frame"; ms: number; at: number }
	| { type: "external" }
	| { type: "ad"; on: boolean; at: number }
	| {
			type: "again" | "slower" | "skip" | "check" | "next" | "muteLine";
			nowMs: number;
			at: number;
			/** У `check`: сколько угадывали слова. */
			spentMs?: number;
	  }
	/** Крестик на слове: убрать его на всём видео. */
	| { type: "muteWord"; word: number; nowMs: number; at: number }
	| { type: "setBox"; box: number; text: string }
	| { type: "fill"; box: number; words: readonly string[]; stay?: boolean }
	| { type: "letter" | "word" | "meaning" | "showMe" | "iWasRight" }
	| { type: "practiceMissed" | "nextRound"; at: number }
	| { type: "stop" };

export interface GameStep {
	game: Game;
	effects: GameEffect[];
}

const PLAY: GameEffect = { type: "play" };
const PAUSE: GameEffect = { type: "pause" };
const NORMAL: GameEffect = { type: "rate", slow: false };

export function createGame(
	known: Iterable<string> = [],
	muted: Muted = NO_MUTED,
): Game {
	return {
		stage: { kind: "start" },
		round: 0,
		mode: "clip",
		queue: [],
		known: new Set(known),
		answers: [],
		muted,
		done: new Set(),
		after: -1,
	};
}

const stay = (game: Game): GameStep => ({ game, effects: [] });
const to = (
	game: Game,
	stage: Stage,
	effects: GameEffect[] = [],
): GameStep => ({ game: { ...game, stage }, effects });

/** Фраза по индексу, который гарантированно есть в колоде. */
function phraseAt(deck: Deck, index: number): Phrase {
	const phrase = deck.phrases[index];
	if (!phrase) throw new RangeError(`нет фразы с индексом ${index}`);
	return phrase;
}

function newTurn(game: Game, deck: Deck, index: number): Turn {
	const phrase = phraseAt(deck, index);
	const { words, key, lang } = phrase;
	const asked = blanks(
		words,
		deck.level,
		key,
		askableOf(phrase, game.muted),
		lang,
	);
	return {
		index,
		asked,
		boxes: words.map((word, i) => (asked.includes(i) ? "" : word)),
		replays: 0,
		letters: 0,
		wordGiven: false,
		meaning: false,
		revealed: false,
	};
}

/** Следующая фраза, которую спросим; `null` — круг кончился. */
export function nextAsked(game: Game, deck: Deck, from: number): number | null {
	if (game.mode === "missed") return game.queue[0] ?? null;
	const end = deck.rounds[game.round]?.to ?? 0;
	for (let i = from; i < end; i++) {
		const phrase = phraseAt(deck, i);
		const { key } = phrase;
		if (game.done.has(i) || isSilent(phrase, game.muted)) continue;
		if (deck.repeats === "type" || !game.known.has(key)) return i;
	}
	return null;
}

/** Сколько строк спросит круг. */
export function roundLines(game: Game, deck: Deck, round: number): number {
	const { from, to } = deck.rounds[round] ?? { from: 0, to: 0 };
	return linesIn(game, deck, from, to);
}

/** Сколько строк ещё спросят между этими местами. */
export function linesIn(
	game: Game,
	deck: Deck,
	from: number,
	to: number,
): number {
	const asked = deck.phrases
		.slice(from, to)
		.filter((p, k) => !game.done.has(from + k) && !isSilent(p, game.muted));
	if (deck.repeats === "type") return asked.length;
	const keys = new Set(asked.map((phrase) => phrase.key));
	return [...keys].filter((key) => !game.known.has(key)).length;
}

/** Пройдено всё: ни одной строки ползунком не перепрыгнули. */
export const isComplete = (game: Game, deck: Deck): boolean =>
	deck.phrases.every(
		(phrase, i) =>
			game.done.has(i) ||
			isSilent(phrase, game.muted) ||
			(deck.repeats === "play" && game.known.has(phrase.key)),
	);

/** Следующий круг, где есть что спросить. */
export function nextRoundOf(game: Game, deck: Deck): number | null {
	for (let round = game.round + 1; round < deck.rounds.length; round++)
		if (roundLines(game, deck, round)) return round;
	return null;
}

/** Фраза сначала: перемотка в её начало; скорость трогаем, только если она меняется. */
function playPhrase(
	deck: Deck,
	index: number,
	slow: boolean,
	wasSlow: boolean,
	at: number,
): { seek: Seek; effects: GameEffect[] } {
	const { fromMs, toMs } = phraseAt(deck, index);
	const effects: GameEffect[] = [{ type: "seek", ms: fromMs }, PLAY];
	if (slow !== wasSlow) effects.unshift({ type: "rate", slow });
	return { seek: { ms: fromMs, at, limit: toMs }, effects };
}

function startPhrase(
	game: Game,
	deck: Deck,
	index: number,
	at: number,
): GameStep {
	const { seek, effects } = playPhrase(deck, index, false, false, at);
	const turn = newTurn(game, deck, index);
	return to(game, { kind: "phrase", turn, seek, slow: false }, effects);
}

// Клип уже звучит из этой фразы: перематывать незачем.
const joinPhrase = (
	game: Game,
	deck: Deck,
	index: number,
	effects: GameEffect[],
) =>
	to(
		game,
		{
			kind: "phrase",
			turn: newTurn(game, deck, index),
			seek: null,
			slow: false,
		},
		effects,
	);

function goTo(
	game: Game,
	deck: Deck,
	target: number,
	after: number,
	nowMs: number,
	at: number,
): GameStep {
	const { startMs, fromMs } = phraseAt(deck, target);
	if (game.mode === "missed" || nowMs > startMs + LATE_MS)
		return startPhrase(game, deck, target, at);
	if (nowMs >= fromMs) return joinPhrase(game, deck, target, [PLAY]);
	return to(game, { kind: "lead", target, after, seek: null }, [PLAY]);
}

/** Место, с которого YouTube вот-вот начнёт автопереход. */
export const isEnding = (deck: Deck, ms: number): boolean =>
	deck.durationMs !== undefined && ms >= deck.durationMs - END_GUARD_MS;

/** `fromMs` — клип дошёл до итогов сам, отсюда и доиграет. */
function finish(
	game: Game,
	deck: Deck,
	fromMs: number | null = null,
): GameStep {
	const summary = summarize(game.answers);
	const { mode, round } = game;
	const outro =
		fromMs !== null &&
		mode === "clip" &&
		deck.durationMs !== undefined &&
		nextRoundOf(game, deck) === null;
	const go = outro && !isEnding(deck, fromMs);
	return to(game, { kind: "finished", summary, outro }, [
		go ? PLAY : PAUSE,
		{ type: "finished", mode, round, summary },
	]);
}

const arrived = (seek: Seek, ms: number, at: number) =>
	(Math.abs(ms - seek.ms) <= ARRIVE_MS && ms < seek.limit) ||
	at - seek.at >= ARRIVE_WAIT_MS;

/** Первая строка для ответа от этого места: в своём круге, потом в следующих. */
function findFrom(
	game: Game,
	deck: Deck,
	from: number,
): { round: number; target: number } | null {
	for (const [round, { from: first, to: end }] of deck.rounds.entries()) {
		if (end <= from) continue;
		const target = nextAsked({ ...game, round }, deck, Math.max(from, first));
		if (target !== null) return { round, target };
	}
	return null;
}

function start(
	game: Game,
	deck: Deck,
	event: GameEvent & { type: "start" },
): GameStep {
	const fresh: Game = {
		...game,
		round: 0,
		mode: "clip",
		queue: [],
		answers: [],
		muted: deck.muted ?? NO_MUTED,
		done: new Set(),
		after: -1,
	};
	const from = event.seekMs === null ? firstAt(deck.phrases, event.nowMs) : 0;
	const found = findFrom(fresh, deck, from);
	if (!found) return finish(fresh, deck);
	const { target } = found;
	fresh.round = found.round;
	fresh.after = target - 1;
	const { seekMs: ms, nowMs, at } = event;
	if (ms === null) return goTo(fresh, deck, target, from - 1, nowMs, at);
	if (phraseAt(deck, target).fromMs <= ms)
		return startPhrase(fresh, deck, target, at);
	const seek: Seek = { ms, at, limit: Number.POSITIVE_INFINITY };
	return to(fresh, { kind: "lead", target, after: from - 1, seek }, [
		{ type: "seek", ms },
		PLAY,
	]);
}

function leadFrame(
	game: Game,
	stage: Lead | Passing,
	deck: Deck,
	ms: number,
	at: number,
): GameStep {
	if (stage.kind === "lead" && stage.seek && !arrived(stage.seek, ms, at))
		return stay(game);
	const { target, after } = stage;
	const phrase = phraseAt(deck, target);
	if (ms > phrase.startMs + LATE_MS) return startPhrase(game, deck, target, at);
	if (ms >= phrase.fromMs) return joinPhrase(game, deck, target, []);
	// Фразы по пути не спрашиваем: звучат с показанным текстом.
	const index = deck.phrases.findLastIndex(
		(p, i) => i > after && i < target && p.startMs <= ms && ms < p.endMs,
	);
	return to(
		game,
		index >= 0
			? { kind: "passing", target, after, index }
			: { kind: "lead", target, after, seek: null },
	);
}

function soundFrame(
	game: Game,
	stage: Sounding | Marked,
	deck: Deck,
	ms: number,
	at: number,
): GameStep {
	if (stage.seek && !arrived(stage.seek, ms, at)) return stay(game);
	if (ms < phraseAt(deck, stage.turn.index).toMs)
		return stage.seek ? to(game, { ...stage, seek: null }) : stay(game);
	const effects = stage.slow ? [PAUSE, NORMAL] : [PAUSE];
	return stage.kind === "marked"
		? to(game, { ...stage, playing: false, seek: null, slow: false }, effects)
		: to(game, { kind: "typing", turn: stage.turn }, effects);
}

function frame(
	game: Game,
	stage: ActiveStage,
	deck: Deck,
	ms: number,
	at: number,
): GameStep {
	if (stage.kind === "lead" || stage.kind === "passing")
		return leadFrame(game, stage, deck, ms, at);
	if (stage.kind === "phrase" || (stage.kind === "marked" && stage.playing))
		return soundFrame(game, stage, deck, ms, at);
	// После `ended` ставить паузу поздно: отсчёт уже идёт (Д0).
	if (stage.kind === "finished" && stage.outro && isEnding(deck, ms))
		return { game, effects: [PAUSE] };
	return stay(game);
}

function replay(
	game: Game,
	stage: ActiveStage,
	deck: Deck,
	slow: boolean,
	at: number,
): GameStep {
	if (stage.kind === "lead" || stage.kind === "passing")
		return slow ? stay(game) : { game, effects: [PLAY] };
	if (
		stage.kind !== "phrase" &&
		stage.kind !== "typing" &&
		stage.kind !== "marked"
	)
		return stay(game);
	const wasSlow = stage.kind !== "typing" && stage.slow;
	const { turn } = stage;
	const { seek, effects } = playPhrase(deck, turn.index, slow, wasSlow, at);
	if (stage.kind === "marked")
		return to(game, { ...stage, playing: true, seek, slow }, effects);
	const heard = { ...turn, replays: turn.replays + 1 };
	return to(game, { kind: "phrase", turn: heard, seek, slow }, effects);
}

const isBlank = (turn: Turn) =>
	turn.asked.every((i) => !(turn.boxes[i] ?? "").trim());

function check(
	game: Game,
	stage: Sounding | Typing,
	deck: Deck,
	spentMs: number,
): GameStep {
	const { turn } = stage;
	if (isBlank(turn)) return stay(game);
	const { words, lang } = phraseAt(deck, turn.index);
	const sounding = stage.kind === "phrase";
	return to(game, {
		kind: "marked",
		turn,
		result: markAnswer(words, turn.asked, turn.boxes, lang),
		forgiven: false,
		spentMs,
		playing: sounding,
		seek: sounding ? stage.seek : null,
		slow: sounding && stage.slow,
	});
}

/** Клип прошёл строку: второй раз в этом проходе её не спросят. */
const pass = (game: Game, index: number): Game =>
	game.mode === "clip"
		? { ...game, done: new Set(game.done).add(index), after: index }
		: game;

/** Ответ на проверенную строку. */
function recorded(
	game: Game,
	stage: Marked,
	deck: Deck,
): { done: Game; answer: Answer } {
	const { turn, result, forgiven } = stage;
	const { key } = phraseAt(deck, turn.index);
	const answer = answerOf(turn.index, key, result, {
		revealed: turn.revealed,
		wordGiven: turn.wordGiven,
		forgiven,
		ms: stage.spentMs,
	});
	const known = new Set(game.known);
	if (answer.right) known.add(key);
	else known.delete(key);
	const done: Game = {
		...pass(game, turn.index),
		known,
		answers: [...game.answers, answer],
		queue: game.queue.slice(1),
	};
	return { done, answer };
}

function next(
	game: Game,
	stage: Marked,
	deck: Deck,
	nowMs: number,
	at: number,
): GameStep {
	const { done, answer } = recorded(game, stage, deck);
	return leave(done, stage, deck, nowMs, at, { type: "record", answer });
}

/** Ползунок: строки, через которые перепрыгнули, в этом проходе не спрашиваются. */
function jump(
	game: Game,
	stage: Lead | Passing | Sounding | Typing | Marked,
	deck: Deck,
	ms: number,
	at: number,
): GameStep {
	if ("turn" in stage) {
		const { fromMs, endMs } = phraseAt(deck, stage.turn.index);
		// В пределах строки — «Again»: набранное цело.
		if (fromMs <= ms && ms < endMs) return replay(game, stage, deck, false, at);
	}
	const effects: GameEffect[] = [];
	let base = game;
	if (stage.kind === "marked") {
		const { done, answer } = recorded(game, stage, deck);
		base = done;
		effects.push({ type: "record", answer });
	}
	if ("slow" in stage && stage.slow) effects.push(NORMAL);
	const from = firstAt(deck.phrases, ms);
	const found = findFrom(base, deck, from);
	// Дальше спрашивать нечего: пропущенное раньше — сознательный выбор.
	const onward = found
		? goTo(
				{ ...base, round: found.round, after: found.target - 1 },
				deck,
				found.target,
				from - 1,
				ms,
				at,
			)
		: finish(
				{
					...base,
					round: deck.rounds.length - 1,
					after: deck.phrases.length - 1,
				},
				deck,
				ms,
			);
	effects.push(...onward.effects, { type: "moved" });
	return { game: onward.game, effects };
}

/** От этой фразы к следующей. */
function leave(
	game: Game,
	stage: Sounding | Typing | Marked,
	deck: Deck,
	nowMs: number,
	at: number,
	why: GameEffect,
): GameStep {
	const { index } = stage.turn;
	const target = nextAsked(game, deck, index + 1);
	const onward =
		target === null
			? finish(game, deck, nowMs)
			: goTo(game, deck, target, index, nowMs, at);
	const before = [why];
	if ("slow" in stage && stage.slow) before.push(NORMAL);
	return { game: onward.game, effects: [...before, ...onward.effects] };
}

/** Убрать слово или строку. Строки, где спрашивать стало нечего, уходят и из ошибок круга. */
function mute(
	game: Game,
	stage: Sounding | Typing | Marked,
	deck: Deck,
	event: { word: number | null; nowMs: number; at: number },
): GameStep {
	const { turn } = stage;
	const phrase = phraseAt(deck, turn.index);
	const { words, key, lang } = phrase;
	const word = event.word === null ? null : compared(words[event.word] ?? "");
	if (word === "") return stay(game);
	const muted: Muted =
		word === null
			? { ...game.muted, lines: addTo(game.muted.lines, key) }
			: { ...game.muted, words: addTo(game.muted.words, word) };
	const loud = (i: number) => !isSilent(phraseAt(deck, i), muted);
	const now: Game = {
		...game,
		muted,
		queue: game.queue.filter(loud),
		answers: game.answers.filter((answer) => loud(answer.index)),
	};
	const why: GameEffect = { type: "mute", muted };
	const askable = askableOf(phrase, muted);
	const left = turn.asked.filter((i) => askable.includes(i));
	if (!loud(turn.index) || (stage.kind === "marked" && !left.length)) {
		const queue = now.queue.filter((i) => i !== turn.index);
		const gone = { ...pass(now, turn.index), queue };
		return leave(gone, stage, deck, event.nowMs, event.at, why);
	}
	// На Half и Few могла уйти единственная клетка: выбираем другую.
	const asked = left.length
		? left
		: blanks(words, deck.level, key, askable, lang);
	const boxes = words.map((text, i) =>
		asked.includes(i) ? (left.includes(i) ? (turn.boxes[i] ?? "") : "") : text,
	);
	const next = { ...turn, asked, boxes };
	return stage.kind === "marked"
		? to(
				now,
				{
					...stage,
					turn: next,
					result: markAnswer(words, asked, boxes, lang),
				},
				[why],
			)
		: to(now, { ...stage, turn: next }, [why]);
}

/**
 * Несколько слов сразу (вставка, пробел): по спрошенным клеткам от `box`; `focus` — куда встать.
 * `stay` — набор через IME (Я9c): фокус остаётся на последнем слове, его могут дописывать
 * (`勉強し` + `ています`); лишние слова не теряются, а уходят в последнюю клетку.
 */
export function fillBoxes(
	boxes: readonly string[],
	asked: readonly number[],
	box: number,
	words: readonly string[],
	stay = false,
): { boxes: string[]; focus: number } {
	const filled = [...boxes];
	if (!words.length) return { boxes: filled, focus: box };
	const places = asked.filter((i) => i >= box);
	const placed =
		stay && words.length > places.length && places.length
			? [
					...words.slice(0, places.length - 1),
					words.slice(places.length - 1).join(""),
				]
			: words.slice(0, places.length);
	placed.forEach((word, k) => {
		filled[places[k] ?? box] = word;
	});
	const focus = stay
		? places[placed.length - 1]
		: (places[words.length] ?? asked.at(-1));
	return { boxes: filled, focus: focus ?? box };
}

function edit(
	game: Game,
	stage: Sounding | Typing,
	deck: Deck,
	event: GameEvent,
): GameStep {
	const { turn } = stage;
	const { words, lang } = phraseAt(deck, turn.index);
	const put = (change: Partial<Turn>, effects: GameEffect[] = []) =>
		to(game, { ...stage, turn: { ...turn, ...change } }, effects);
	const give = (fill: Fill | null, change: Partial<Turn>) =>
		fill
			? put({ ...change, boxes: turn.boxes.with(fill.index, fill.text) }, [
					{ type: "focus", box: fill.index },
				])
			: stay(game);
	switch (event.type) {
		case "setBox":
			return turn.asked.includes(event.box)
				? put({ boxes: turn.boxes.with(event.box, event.text) })
				: stay(game);
		case "fill": {
			const { boxes, focus } = fillBoxes(
				turn.boxes,
				turn.asked,
				event.box,
				event.words,
				event.stay,
			);
			return put({ boxes }, [{ type: "focus", box: focus }]);
		}
		case "letter":
			return give(giveLetter(words, turn.asked, turn.boxes, lang), {
				letters: turn.letters + 1,
			});
		case "word":
			return give(giveWord(words, turn.asked, turn.boxes, lang), {
				wordGiven: true,
			});
		case "meaning":
			return put({ meaning: true });
		case "showMe":
			return put({ revealed: true, boxes: [...words] });
		default:
			return stay(game);
	}
}

function resume(
	game: Game,
	back: ActiveStage,
	deck: Deck,
	at: number,
): GameStep {
	switch (back.kind) {
		case "start":
			return to(game, back);
		case "passing":
			return to(game, back, [PLAY]);
		case "lead": {
			if (!back.seek) return to(game, back, [PLAY]);
			// Реклама перебила нашу перемотку: повторяем.
			const seek = { ...back.seek, at };
			return to(game, { ...back, seek }, [{ type: "seek", ms: seek.ms }, PLAY]);
		}
		case "phrase": {
			// Скорость на время рекламы вернули, поэтому «была медленной» — нет.
			const { slow, turn } = back;
			const { seek, effects } = playPhrase(deck, turn.index, slow, false, at);
			return to(game, { ...back, seek }, effects);
		}
		case "marked":
			return to(game, { ...back, playing: false, seek: null, slow: false }, [
				PAUSE,
			]);
		case "finished":
			return to(game, back, [back.outro ? PLAY : PAUSE]);
		default:
			return to(game, back, [PAUSE]);
	}
}

/** Следующий круг по клипу или проход по ошибкам: первая фраза сразу, с её начала. */
function again(game: Game, deck: Deck, at: number): GameStep {
	const target = nextAsked(game, deck, deck.rounds[game.round]?.from ?? 0);
	return target === null
		? finish(game, deck)
		: startPhrase(game, deck, target, at);
}

export function step(game: Game, event: GameEvent, deck: Deck): GameStep {
	const { stage } = game;
	if (event.type === "stop")
		return {
			game: createGame(game.known, game.muted),
			effects: [PAUSE, NORMAL],
		};
	if (stage.kind === "suspended")
		return event.type === "ad" && !event.on
			? resume(game, stage.back, deck, event.at)
			: stay(game);
	const writing =
		stage.kind === "phrase" || stage.kind === "typing" ? stage : null;
	switch (event.type) {
		case "start":
			return stage.kind === "start" ? start(game, deck, event) : stay(game);
		case "resume": {
			if (stage.kind !== "start") return stay(game);
			if (event.target !== null)
				return startPhrase(game, deck, event.target, event.at);
			// Без `finished`: рекорд этого прохода уже посчитан.
			const summary = summarize(game.answers);
			return to(game, { kind: "finished", summary, outro: false }, [PAUSE]);
		}
		case "jump":
			// Во втором проходе игра сама ходит по строкам.
			return game.mode === "clip" &&
				stage.kind !== "start" &&
				stage.kind !== "finished"
				? jump(game, stage, deck, event.ms, event.at)
				: stay(game);
		case "frame":
			return frame(game, stage, deck, event.ms, event.at);
		case "external":
			// Видео запустили мимо игры, пока оно должно стоять.
			return stage.kind === "typing" ||
				(stage.kind === "finished" && !stage.outro) ||
				(stage.kind === "marked" && !stage.playing)
				? { game, effects: [PAUSE] }
				: stay(game);
		case "ad":
			return event.on
				? to(
						game,
						{ kind: "suspended", back: stage },
						"slow" in stage && stage.slow ? [NORMAL] : [],
					)
				: stay(game);
		case "again":
		case "slower":
			return replay(game, stage, deck, event.type === "slower", event.at);
		case "skip":
			return (stage.kind === "lead" || stage.kind === "passing") &&
				canSkip(game, deck, event.nowMs)
				? startPhrase(game, deck, stage.target, event.at)
				: stay(game);
		case "check":
			return writing
				? check(game, writing, deck, event.spentMs ?? 0)
				: stay(game);
		case "next":
			return stage.kind === "marked"
				? next(game, stage, deck, event.nowMs, event.at)
				: stay(game);
		case "muteLine":
		case "muteWord": {
			const open = writing ?? (stage.kind === "marked" ? stage : null);
			const word = event.type === "muteWord" ? event.word : null;
			return open ? mute(game, open, deck, { ...event, word }) : stay(game);
		}
		case "iWasRight":
			return stage.kind === "marked" && canPassAsRight(game, deck)
				? to(game, { ...stage, forgiven: !stage.forgiven })
				: stay(game);
		case "practiceMissed": {
			if (stage.kind !== "finished" || !stage.summary.missed.length)
				return stay(game);
			const queue = stage.summary.missed;
			return again(
				{ ...game, mode: "missed", queue, answers: [] },
				deck,
				event.at,
			);
		}
		case "nextRound": {
			const round = nextRoundOf(game, deck);
			if (stage.kind !== "finished" || round === null) return stay(game);
			return again(
				{
					...game,
					mode: "clip",
					queue: [],
					answers: [],
					round,
					after: (deck.rounds[round]?.from ?? 0) - 1,
				},
				deck,
				event.at,
			);
		}
		default:
			return writing ? edit(game, writing, deck, event) : stay(game);
	}
}

/** Показать ли «Skip»: до фразы больше 3 с. */
export function canSkip(game: Game, deck: Deck, nowMs: number): boolean {
	const { stage } = game;
	if (stage.kind !== "lead" && stage.kind !== "passing") return false;
	if (stage.kind === "lead" && stage.seek) return false;
	return phraseAt(deck, stage.target).fromMs - nowMs > SKIP_MS;
}

/** Показать ли «I was right»: у автосубтитров после проверки с ошибкой. */
export function canPassAsRight(game: Game, deck: Deck): boolean {
	const { stage } = game;
	return (
		deck.asr &&
		stage.kind === "marked" &&
		!stage.turn.revealed &&
		mistakes(stage.result) > 0
	);
}
