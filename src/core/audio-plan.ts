import type { WordRow } from "./collection";
import type { Cue } from "./cues";
import type { PeekRow } from "./diary";
import { phraseCards, sameLine } from "./export";

// Что записывать и где резать клип (F8). Чистые функции, браузера нет.

/** Клип = `[startMs − 250, endMs + 250]`, но не заходит в соседние фразы. */
export const CLIP_PAD_MS = 250;

/** Строка `audio` (SPEC §5). */
export interface AudioRow {
	id: string;
	bytes: Uint8Array;
	ext: "m4a" | "wav";
	seconds?: number;
	createdAt: number;
}

/** Одна реплика, которой нужен клип, и кому он достанется. */
export interface AudioLine {
	cueId: string;
	startMs: number;
	endMs: number;
	text: string;
	wordIds: string[];
	peekKeys: string[];
}

/**
 * Реплики без клипа: примеры слов (и экспортированных тоже: Words дополнит пустой `exampleAudio`)
 * и фразы-карточки. Слова и фразы одной реплики (`sameLine`) делят один клип. По времени.
 */
export function audioPlan(
	words: readonly WordRow[],
	peeks: readonly PeekRow[],
): AudioLine[] {
	const candidates: (AudioLine & { kind: "word" | "peek" })[] = [];
	for (const word of words)
		if (!word.audioKey)
			candidates.push({
				kind: "word",
				cueId: word.cueId,
				startMs: word.startMs,
				endMs: word.endMs,
				text: word.example,
				wordIds: [word.id],
				peekKeys: [],
			});
	for (const peek of phraseCards(peeks, words))
		if (!peek.audioKey)
			candidates.push({
				kind: "peek",
				cueId: peek.cueId,
				startMs: peek.startMs,
				endMs: peek.endMs,
				text: peek.text,
				wordIds: [],
				peekKeys: [peek.key],
			});
	candidates.sort((a, b) => a.startMs - b.startMs);
	const lines: AudioLine[] = [];
	for (const { kind: _kind, ...cand } of candidates) {
		const line = lines.find((l) => sameLine(l, cand));
		if (line) {
			line.wordIds.push(...cand.wordIds);
			line.peekKeys.push(...cand.peekKeys);
		} else lines.push(cand);
	}
	return lines;
}

/**
 * Границы клипа по времени видео: запас ±250 мс, но не раньше конца предыдущей фразы и не
 * позже начала следующей. Сосед, зашедший внутрь фразы, запаса с этой стороны не оставляет.
 */
export function clipBounds(
	line: Pick<AudioLine, "cueId" | "startMs" | "endMs">,
	cues: readonly Cue[],
): { fromMs: number; toMs: number } {
	const others = cues.filter(
		(cue) =>
			!sameLine(
				{ cueId: cue.id, startMs: cue.startMs, endMs: cue.endMs },
				line,
			),
	);
	let prevEnd = Number.NEGATIVE_INFINITY;
	let nextStart = Number.POSITIVE_INFINITY;
	for (const cue of others) {
		if (cue.startMs < line.startMs) prevEnd = Math.max(prevEnd, cue.endMs);
		else if (cue.startMs > line.startMs)
			nextStart = Math.min(nextStart, cue.startMs);
	}
	return {
		fromMs: Math.max(
			0,
			line.startMs - CLIP_PAD_MS,
			Math.min(prevEnd, line.startMs),
		),
		toMs: Math.min(line.endMs + CLIP_PAD_MS, Math.max(nextStart, line.endMs)),
	};
}
