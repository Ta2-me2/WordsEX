import { type AsrWord, wordRange } from "./asr";
import { type Cue, tokenize } from "./cues";
import { lcs, wordKey } from "./llm/align";

// Подсветка произносимых слов автосубтитров (F2, этап 11c): слово строки горит, когда наступило
// время его слова в потоке ASR, а не равной доли фразы.

/**
 * Время начала каждого токена строки — по словам потока из диапазона фразы. Токены сопоставляются
 * со словами наибольшей общей подпоследовательностью: обычно один к одному, но очистка и модель
 * могут убрать или склеить слово. Токен без пары берёт время соседа слева, первые — справа.
 * Фраза не ASR или ни одно слово не совпало — `null`, подсветки нет.
 */
export function tokenTimes(
	cue: Cue,
	words: readonly AsrWord[],
): number[] | null {
	const range = wordRange(cue.id);
	if (!range) return null;
	const stream = words.slice(range[0], range[1] + 1);
	const tokens = tokenize(cue.text);
	const pairs = lcs(
		tokens.map((t) => wordKey(t.text)),
		stream.map((w) => wordKey(tokenize(w.text)[0]?.text ?? w.text)),
	);
	if (!pairs.length) return null;
	const times: (number | null)[] = tokens.map(() => null);
	for (const [t, w] of pairs) times[t] = stream[w]?.startMs ?? null;
	let current = times.find((ms) => ms !== null) ?? 0;
	return times.map((ms) => {
		if (ms !== null) current = ms;
		return current;
	});
}

/** Сколько речи приходится на знак строки, если говорят неспешно. */
const CHAR_MS = 90;
/** Субтитр держится на экране чуть дольше речи. */
const SPEECH_SHARE = 0.9;

/**
 * Время начала каждого токена на глаз — по месту слова в строке (этап 35). Точных времён нет у
 * субтитров, написанных людьми: Netflix, часть YouTube. Короткую реплику, которая долго висит,
 * договаривают раньше её конца.
 */
export function guessTimes({ text, startMs, endMs }: Cue): number[] {
	const speech = Math.min(
		(endMs - startMs) * SPEECH_SHARE,
		text.length * CHAR_MS,
	);
	return tokenize(text).map(
		(token) => startMs + (token.start / text.length) * speech,
	);
}

/** Сколько токенов уже сказано к моменту `nowMs`: времена идут по порядку. */
export function spokenCount(times: readonly number[], nowMs: number): number {
	let n = 0;
	while (n < times.length && (times[n] ?? 0) <= nowMs) n++;
	return n;
}

/** Запас вокруг цели перемотки, в который должен попасть кадр. */
export const CLOCK_SLACK_MS = 250;
/** Дольше кадры до цели не ждём: перемотку могли перебить. */
export const CLOCK_WAIT_MS = 1000;

/**
 * Часы подсветки. Своя перемотка (←, →, ↓) сразу ставит время на цель: подсветка начинается
 * заново без мигания. Кадры старой позиции, пришедшие до перемотки, пропускаются.
 */
export interface Clock {
	ms: number;
	/** Цель своей перемотки, пока кадры до неё не дошли, и когда она началась. */
	seek: { ms: number; at: number } | null;
}

export const CLOCK_START: Clock = { ms: 0, seek: null };

export const clockSeek = (ms: number, at: number): Clock => ({
	ms,
	seek: { ms, at },
});

/** Кадр плеера в момент `at` (часы страницы). */
export function clockFrame(clock: Clock, mediaMs: number, at: number): Clock {
	const { seek } = clock;
	if (
		seek &&
		Math.abs(mediaMs - seek.ms) > CLOCK_SLACK_MS &&
		at - seek.at < CLOCK_WAIT_MS
	)
		return clock;
	return { ms: mediaMs, seek: null };
}
