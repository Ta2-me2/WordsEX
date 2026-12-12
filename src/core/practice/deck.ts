import type { AsrWord } from "../asr";
import type { Cue } from "../cues";
import type { LangCode } from "../languages";
import type { Level } from "./blanks";
import type { Deck } from "./game";
import {
	buildPhrases,
	firstAt,
	type Phrase,
	planRounds,
	type Repeats,
} from "./phrases";
import { isSilent, type Muted, NO_MUTED } from "./sounds";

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
	muted: Muted = NO_MUTED,
): number {
	const asked = phrases.filter((phrase) => !isSilent(phrase, muted));
	return repeats === "type"
		? asked.length
		: new Set(asked.map((phrase) => phrase.key)).size;
}

export function buildDeck(input: {
	cues: readonly Cue[];
	words?: readonly AsrWord[];
	durationMs?: number;
	/** С какого места видео; нет — с начала. */
	fromMs?: number;
	muted?: Muted;
	repeats: Repeats;
	level: Level;
	asr: boolean;
	/** Язык дорожки (Я8a); нет — английский. */
	lang?: LangCode;
}): Deck {
	const { cues, words, durationMs, fromMs, repeats, level, asr } = input;
	const phrases = buildPhrases(cues, words, durationMs, input.lang);
	const from = fromMs === undefined ? 0 : firstAt(phrases, fromMs);
	const rounds = planRounds(phrases, repeats, {
		from,
		...(input.muted && { muted: input.muted }),
	});
	// Начали с места, а ползунок увели назад: строки до него — тоже игра.
	if (rounds[0]) rounds[0] = { ...rounds[0], from: 0 };
	const { muted = NO_MUTED } = input;
	return {
		phrases,
		rounds,
		repeats,
		level,
		asr,
		muted,
		...(durationMs && { durationMs }),
	};
}
