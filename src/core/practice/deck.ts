import type { AsrWord } from "../asr";
import type { Cue } from "../cues";
import type { Level } from "./blanks";
import type { Deck } from "./game";
import { buildPhrases, type Phrase, type Repeats } from "./phrases";

// Колода игры (F16): фразы вкладки и настройки, замороженные на «Start».

const SAME_VIDEO_MS = 1500;

/**
 * Длина видео: `<video>` точнее, но во время рекламы и сразу после неё отдаёт чужую; данные
 * плеера — целые секунды.
 */
export function videoDuration(
	videoMs: number,
	listedMs: number,
): number | undefined {
	if (!Number.isFinite(videoMs) || videoMs <= 0) return listedMs || undefined;
	if (listedMs <= 0) return videoMs;
	return Math.abs(videoMs - listedMs) <= SAME_VIDEO_MS ? videoMs : listedMs;
}

/** Сколько строк придётся написать. */
export function askedCount(
	phrases: readonly Phrase[],
	repeats: Repeats,
): number {
	const asked = phrases.filter((phrase) => !phrase.filler);
	return repeats === "type"
		? asked.length
		: new Set(asked.map((phrase) => phrase.key)).size;
}

export function buildDeck(input: {
	cues: readonly Cue[];
	words?: readonly AsrWord[];
	durationMs?: number;
	repeats: Repeats;
	level: Level;
	asr: boolean;
}): Deck {
	const { cues, words, durationMs, repeats, level, asr } = input;
	const phrases = buildPhrases(cues, words, durationMs);
	// Круги по 20 — Д4: без памяти и «Next 20» остаток был бы недоступен.
	const rounds = phrases.length ? [{ from: 0, to: phrases.length }] : [];
	return { phrases, rounds, repeats, level, asr };
}
