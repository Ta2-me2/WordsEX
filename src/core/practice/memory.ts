import {
	createGame,
	type Deck,
	type Game,
	nextAsked,
	nextRoundOf,
} from "./game";
import { firstAt, type Phrase } from "./phrases";
import { isSilent, type Muted, NO_MUTED } from "./sounds";
import { type Answer, type Kind, summarize } from "./stats";

// Память игры по видео (F16). Фразы хранятся текстом и временем: номера перенарезка меняет.

/** Разброс начала той же фразы. */
const SAME_MS = 50;
/** Хвост фразы у другой нарезки бывает длиннее. */
const TAIL_SLACK_MS = 300;

/** Фраза, которую найдём и после перенарезки. */
export interface Spot {
	key: string;
	startMs: number;
	endMs: number;
}

/** `kind` и `ms` нет у записей Д4. */
export type SavedAnswer = Omit<Answer, "index" | "kind" | "ms"> & {
	kind?: Kind;
	ms?: number;
	startMs: number;
	endMs: number;
};

/** Незаконченный проход. */
export interface SavedRun {
	/** Начат с начала видео: только такой даёт рекорд. */
	full: boolean;
	/** Первая фраза каждого круга. */
	rounds: Spot[];
	round: number;
	mode: Game["mode"];
	/** Закрыт на итогах. */
	results: boolean;
	/** Строки, на которые уже ответили; нет у записей Д4. */
	done?: Spot[];
	/** После этой строки идёт клип. */
	last: Spot | null;
	/** Что осталось во втором круге. */
	queue: Spot[];
	/** Ответы этого круга или прохода по ошибкам. */
	answers: SavedAnswer[];
	/** Слова первых ответов за весь проход. */
	asked: number;
	correct: number;
}

export interface PracticeLine {
	key: string;
	tries: number;
	right: boolean;
}

export interface PracticeRow {
	/** `trackKey` */
	key: string;
	updatedAt: number;
	/** Массив, а не объект: текст строки бывает `constructor`. */
	lines: PracticeLine[];
	run?: SavedRun;
	best?: number;
	blur?: boolean;
	/** Убранные слова и строки. */
	muted?: Muted;
}

/** Правка записи: целиком её не пишем, чтобы размытие не стёрло прогресс. */
export interface PracticePatch {
	/** Новый проход: засчитанных строк нет. */
	restart?: boolean;
	answer?: { key: string; right: boolean };
	/** `null` — убрать. */
	run?: SavedRun | null;
	/** Пишется больший. */
	best?: number;
	blur?: boolean;
	muted?: Muted;
}

export interface PracticeStore {
	getPractice(key: string): Promise<PracticeRow | null>;
	patchPractice(key: string, patch: PracticePatch): Promise<void>;
}

export interface Totals {
	full: boolean;
	asked: number;
	correct: number;
}

/** Куда вернёт «Continue». */
export interface Resume {
	deck: Deck;
	game: Game;
	to: "clip" | "missed" | "results";
	/** Фраза; у итогов — `null`. */
	target: number | null;
	left: number;
	totals: Totals;
}

export function applyPatch(
	row: PracticeRow | null,
	key: string,
	patch: PracticePatch,
	now: number,
): PracticeRow {
	const { restart, answer, run, best, blur, muted } = patch;
	const next: PracticeRow = { lines: [], ...row, key, updatedAt: now };
	if (restart)
		next.lines = next.lines.map((line) => ({ ...line, right: false }));
	if (answer) {
		const old = next.lines.find((line) => line.key === answer.key);
		const line = { ...answer, tries: (old?.tries ?? 0) + 1 };
		next.lines = old
			? next.lines.map((other) => (other === old ? line : other))
			: [...next.lines, line];
	}
	if (run) next.run = run;
	else if (run === null) delete next.run;
	if (best !== undefined) next.best = Math.max(best, next.best ?? 0);
	if (blur !== undefined) next.blur = blur;
	if (muted) next.muted = muted;
	return next;
}

const spotsOf = (deck: Deck, indexes: readonly number[]): Spot[] =>
	indexes.flatMap((i) => {
		const phrase = deck.phrases[i];
		if (!phrase) return [];
		const { key, startMs, endMs } = phrase;
		return [{ key, startMs, endMs }];
	});

const isOver = (game: Game, deck: Deck): boolean =>
	!summarize(game.answers).missed.length && nextRoundOf(game, deck) === null;

/** Что запомнить после ответа; проход закончен — `null`. */
export function saveRun(
	game: Game,
	deck: Deck,
	totals: Totals,
): SavedRun | null {
	const { mode, round, answers, queue } = game;
	const results = game.stage.kind === "finished";
	if (results && isOver(game, deck)) return null;
	// После перенарезки последние круги бывают за концом фраз: там спрашивать нечего.
	const rounds = deck.rounds.flatMap(({ from }) => spotsOf(deck, [from]));
	const inClip = !results && mode === "clip";
	return {
		...totals,
		rounds,
		round: Math.min(round, rounds.length - 1),
		mode,
		results,
		last: (inClip && spotsOf(deck, [game.after])[0]) || null,
		done: spotsOf(deck, [...game.done]),
		queue: results ? [] : spotsOf(deck, queue),
		answers: answers.flatMap(({ index, ...answer }) =>
			spotsOf(deck, [index]).map(({ startMs, endMs }) => ({
				...answer,
				startMs,
				endMs,
			})),
		),
	};
}

const exactAt = (phrases: readonly Phrase[], spot: Spot): number =>
	phrases.findIndex(
		(p) => p.key === spot.key && Math.abs(p.startMs - spot.startMs) <= SAME_MS,
	);

function afterSpot(phrases: readonly Phrase[], spot: Spot): number {
	const i = exactAt(phrases, spot);
	return i < 0 ? firstAt(phrases, spot.endMs + TAIL_SLACK_MS) : i + 1;
}

function cutAt(phrases: readonly Phrase[], spot: Spot): number {
	const i = exactAt(phrases, spot);
	return i < 0 ? firstAt(phrases, spot.startMs + TAIL_SLACK_MS) : i;
}

/** Фраза ошибки: сама, на том же месте или ближайшая. */
function near(phrases: readonly Phrase[], spot: Spot): number {
	const exact = exactAt(phrases, spot);
	if (exact >= 0) return exact;
	const middle = (spot.startMs + spot.endMs) / 2;
	const at = phrases.findIndex(
		(p) => !p.filler && p.startMs <= middle && middle < p.endMs,
	);
	if (at >= 0) return at;
	const gap = (p: Phrase) => Math.abs(p.startMs - spot.startMs);
	let best: { i: number; gap: number } | null = null;
	for (const [i, phrase] of phrases.entries())
		if (!phrase.filler && (!best || gap(phrase) < best.gap))
			best = { i, gap: gap(phrase) };
	return best?.i ?? -1;
}

const kindOf = ({
	right,
	revealed,
}: Pick<Answer, "right" | "revealed">): Kind =>
	right ? "right" : revealed ? "help" : "wrong";

function restoreAnswers(
	saved: readonly SavedAnswer[],
	phrases: readonly Phrase[],
): Answer[] {
	// Строки больше нет: её ошибка переходит к фразе на том же месте, исправленная — нет.
	const renamed = new Map<string, string>();
	for (const [key, last] of new Map(saved.map((a) => [a.key, a]))) {
		if (last.right || exactAt(phrases, last) >= 0) continue;
		const phrase = phrases[near(phrases, last)];
		if (phrase) renamed.set(key, phrase.key);
	}
	return saved.flatMap(({ startMs, endMs, ...answer }) => {
		const index = near(phrases, { key: answer.key, startMs, endMs });
		const key = renamed.get(answer.key) ?? answer.key;
		const { kind = kindOf(answer), ms = 0 } = answer;
		return index < 0 ? [] : [{ ...answer, kind, ms, key, index }];
	});
}

/** Отвеченные строки; у другой нарезки — только накрытые ответом целиком. */
function doneOf(
	spots: readonly Spot[],
	phrases: readonly Phrase[],
): Set<number> {
	const done = new Set<number>();
	for (const spot of spots) {
		const exact = exactAt(phrases, spot);
		if (exact >= 0) done.add(exact);
		else
			phrases.forEach((p, i) => {
				const inside =
					p.startMs >= spot.startMs - SAME_MS &&
					p.endMs <= spot.endMs + TAIL_SLACK_MS;
				if (inside) done.add(i);
			});
	}
	return done;
}

/** Продолжение прохода на нынешней колоде; продолжать нечего — `null`. */
export function resumeOf(row: PracticeRow | null, deck: Deck): Resume | null {
	const run = row?.run;
	const { phrases } = deck;
	if (!row || !run?.rounds.length || !phrases.length) return null;
	const cuts = run.rounds.map((spot) => cutAt(phrases, spot));
	const rounds = cuts.map((from, i) => ({
		from,
		to: Math.max(from, cuts[i + 1] ?? phrases.length),
	}));
	const round = rounds[run.round];
	if (!round) return null;
	const cards: Deck = { ...deck, rounds };
	const known = row.lines.filter((line) => line.right).map((line) => line.key);
	const muted = deck.muted ?? NO_MUTED;
	const loud = (i: number) => {
		const phrase = phrases[i];
		return phrase !== undefined && !isSilent(phrase, muted);
	};
	const queue = new Set(
		run.queue.map((spot) => near(phrases, spot)).filter(loud),
	);
	const start = run.last ? afterSpot(phrases, run.last) : 0;
	const place = Math.max(round.from, start);
	const game: Game = {
		...createGame(known, muted),
		done: run.done
			? doneOf(run.done, phrases)
			: new Set(phrases.keys().take(run.results ? round.to : place)),
		after: place - 1,
		round: run.round,
		mode: run.mode,
		queue: [...queue],
		answers: restoreAnswers(run.answers, phrases).filter((answer) =>
			loud(answer.index),
		),
	};
	const { full, asked, correct } = run;
	const base = {
		deck: cards,
		game,
		left: queue.size,
		totals: { full, asked, correct },
	};
	const target = run.results ? null : nextAsked(game, cards, place);
	if (target !== null) return { ...base, to: run.mode, target };
	return isOver(game, cards) ? null : { ...base, to: "results", target };
}
