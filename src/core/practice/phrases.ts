import { type AsrWord, WORD_TAIL_MS } from "../asr";
import { type Cue, tokenize } from "../cues";
import { tokenTimes } from "../highlight";
import { compared, wordsOf } from "./marking";

// Фразы диктанта (F16): очищенные реплики, у автосубтитров — поделённые, с окном звучания.

/** Запас звучания до и после фразы. */
export const LEAD_MS = 300;
export const TAIL_MS = 200;
/** Фразу автосубтитров длиннее этого на слух не удержать — делим. */
export const MAX_ASR_PHRASE = 12;
export const MIN_SIDE = 3;
/** Больше стольких строк для ввода — круги по `ROUND_SIZE`. */
export const LONG_GAME = 40;
export const ROUND_SIZE = 20;
/** После `ended` YouTube уже отсчитывает автопереход (Д0): встаём раньше. */
export const END_GUARD_MS = 300;
const MIN_LAST_MS = 200;
const LAST_START_MS = 500;

export interface Phrase {
	/** `cueId`, у частей — `cueId#part`. */
	id: string;
	/** Исходная реплика: её перевод и запись в дневник. */
	cueId: string;
	part: number;
	parts: number;
	/** Номер первого слова части в исходной реплике. */
	firstToken: number;
	startMs: number;
	endMs: number;
	/** Окно звучания. */
	fromMs: number;
	toMs: number;
	text: string;
	words: string[];
	/** Ключ строки: по нему узнаём повтор, он переживает перенарезку. */
	key: string;
	/** Одни междометия — не спрашиваем. */
	filler: boolean;
}

/** Круг — фразы с `from` до `to`, `to` не входит. */
export interface Round {
	from: number;
	to: number;
}

export type Repeats = "play" | "type";

interface Part {
	text: string;
	startMs: number;
	endMs: number;
	firstToken: number;
}

const keyOf = (words: readonly string[]) => words.map(compared).join(" ");

export const lineKey = (text: string): string => keyOf(wordsOf(text));

const FILLER =
	/^(?:o+h+|o{2,}|a+h+|u+h+|h+u+h+|m{2,}|h+m+|e+h+|a+y+|w+o+a+h*|w+h+o+a+h*|w+o{2,}h*|y+e+a+h+|y+a+h+|h+e+y+|l+a+|n+a+|d+a+|d+o{2,}|b+a+|h+a+|h+o{2,})$/i;

/** Одни междометия: `Oh, ooh`, `La-la-la`. */
export function isFiller(words: readonly string[]): boolean {
	return (
		words.length > 0 &&
		words.every((word) =>
			word
				.split(/[-'’]/)
				.map(compared)
				.filter(Boolean)
				.every((part) => FILLER.test(part)),
		)
	);
}

/** Длинная фраза автосубтитров — по самой длинной паузе между словами. */
export function splitAsr(cue: Cue, words: readonly AsrWord[]): Part[] {
	const whole: Part[] = [
		{ text: cue.text, startMs: cue.startMs, endMs: cue.endMs, firstToken: 0 },
	];
	const tokens = tokenize(cue.text);
	if (tokens.length <= MAX_ASR_PHRASE) return whole;
	const times = tokenTimes(cue, words);
	if (!times || times.length !== tokens.length) return whole;
	const time = (i: number) => times[i] ?? 0;

	const cutOf = (from: number, to: number): number | null => {
		let best: { gap: number; off: number; k: number } | null = null;
		const middle = (from + to) / 2;
		for (let k = from + MIN_SIDE; k <= to - MIN_SIDE; k++) {
			const gap = time(k) - time(k - 1);
			const off = Math.abs(k - middle);
			if (gap <= 0) continue;
			if (!best || gap > best.gap || (gap === best.gap && off < best.off))
				best = { gap, off, k };
		}
		return best?.k ?? null;
	};
	const starts: number[] = [];
	const divide = (from: number, to: number) => {
		const k = to - from > MAX_ASR_PHRASE ? cutOf(from, to) : null;
		if (k === null) {
			starts.push(from);
			return;
		}
		divide(from, k);
		divide(k, to);
	};
	divide(0, tokens.length);

	const parts = starts.map((first, n): Part => {
		const next = starts[n + 1];
		const from = first === 0 ? 0 : tokens[first]?.start;
		const to = next === undefined ? undefined : tokens[next]?.start;
		return {
			text: cue.text.slice(from, to).trimEnd(),
			startMs: first === 0 ? cue.startMs : time(first),
			endMs:
				next === undefined
					? cue.endMs
					: Math.min(time(next), time(next - 1) + WORD_TAIL_MS),
			firstToken: first,
		};
	});
	const said = parts.flatMap((part) => wordsOf(part.text));
	const sound =
		said.length === tokens.length &&
		said.every((word, i) => word === tokens[i]?.text) &&
		parts.every((part) => part.endMs > part.startMs);
	return sound ? parts : whole;
}

/**
 * Фразы игры. `cues` — уже очищенные (`session.context().cues`); `words` есть только у
 * автосубтитров. Длительность неизвестна — конец видео не учитываем.
 */
export function buildPhrases(
	cues: readonly Cue[],
	words?: readonly AsrWord[],
	durationMs?: number,
): Phrase[] {
	const duration = durationMs || Number.POSITIVE_INFINITY;
	const drafts = cues
		.flatMap((cue) => {
			const parts = splitAsr(cue, words ?? []);
			return parts.map((part, n) => ({
				...part,
				cue,
				n,
				parts: parts.length,
				words: wordsOf(part.text),
			}));
		})
		.filter(
			(draft) =>
				draft.words.length > 0 && draft.startMs < duration - LAST_START_MS,
		)
		.sort((a, b) => a.startMs - b.startMs);
	return drafts.map((draft, i): Phrase => {
		const { cue, n, parts, startMs, endMs, text, firstToken } = draft;
		// Запас не заходит в соседей, но сама фраза звучит целиком и при наложении.
		const fromMs = Math.min(
			startMs,
			Math.max(0, startMs - LEAD_MS, drafts[i - 1]?.endMs ?? 0),
		);
		const tail = Math.max(
			endMs,
			Math.min(
				endMs + TAIL_MS,
				drafts[i + 1]?.startMs ?? Number.POSITIVE_INFINITY,
			),
		);
		const toMs = Math.max(
			startMs + MIN_LAST_MS,
			Math.min(tail, duration - END_GUARD_MS),
		);
		return {
			id: parts > 1 ? `${cue.id}#${n}` : cue.id,
			cueId: cue.id,
			part: n,
			parts,
			firstToken,
			startMs,
			endMs,
			fromMs,
			toMs,
			text,
			words: draft.words,
			key: keyOf(draft.words),
			filler: isFiller(draft.words),
		};
	});
}

/** С какой фразы начать от этого места видео; дальше фраз нет — их число. */
export function firstAt(phrases: readonly Phrase[], nowMs: number): number {
	const i = phrases.findIndex((phrase) => phrase.endMs > nowMs);
	return i < 0 ? phrases.length : i;
}

/** Круги игры: до 40 строк для ввода — один, больше — по 20. */
export function planRounds(
	phrases: readonly Phrase[],
	repeats: Repeats,
	opts: { from?: number; known?: ReadonlySet<string> } = {},
): Round[] {
	const from = opts.from ?? 0;
	const seen = new Set(opts.known);
	const asked: number[] = [];
	phrases.forEach((phrase, i) => {
		if (i < from || phrase.filler) return;
		if (repeats === "play") {
			if (seen.has(phrase.key)) return;
			seen.add(phrase.key);
		}
		asked.push(i);
	});
	if (!asked.length) return [];
	if (asked.length <= LONG_GAME) return [{ from, to: phrases.length }];
	const rounds: Round[] = [];
	for (let k = 0; k < asked.length; k += ROUND_SIZE)
		rounds.push({
			from: k ? (asked[k] ?? from) : from,
			to: asked[k + ROUND_SIZE] ?? phrases.length,
		});
	return rounds;
}
