import { type Cue, cueAt, lastStartedAtOrBefore } from "./cues";

// Подсказка по ↑ (этап 35): на экране две фразы. Прошлую не расслышали — её читают, с
// переводом. Под ней та, что говорят сейчас: иначе, пока читаешь прошлую, пропускаешь её.

/** Доля фразы, после которой она договорена: субтитр обычно держится чуть дольше речи. */
const SAID = 0.8;
/** Тишина длиннее — другая сцена, и прошлой фразы в ней ещё нет. */
const SCENE_GAP_MS = 5000;

/**
 * Какую фразу спрашивает ↑ в момент `ms`: последнюю договорённую. Прошлой нет (начало фильма или
 * новой сцены) — ту, что звучит. До первой фразы — -1.
 */
export function askedAt(cues: readonly Cue[], ms: number): number {
	const last = lastStartedAtOrBefore(cues, ms);
	if (last <= 0) return last;
	const { startMs, endMs } = cueAt(cues, last);
	const said = ms >= startMs + (endMs - startMs) * SAID;
	const newScene = startMs - cueAt(cues, last - 1).endMs > SCENE_GAP_MS;
	return said || newScene ? last : last - 1;
}

/** Фраза, которую говорят сейчас; замолчали — последняя сказанная. До первой фразы — -1. */
export const soundingAt = lastStartedAtOrBefore;

/**
 * Фраза под спрошенной: что говорят сейчас. Замолчали — остаётся последняя: на неё переводят
 * взгляд, дочитав прошлую. `null` — после спрошенной ещё ничего не сказали.
 */
export function liveAt(
	cues: readonly Cue[],
	ms: number,
	asked: number,
): number | null {
	const last = soundingAt(cues, ms);
	return last > asked ? last : null;
}

/**
 * Когда убрать текст: спрошенную прочитали (`readMs`), а ту, что звучит, договорили. Следующая
 * фраза — уже на слух: текст уходит до неё, а не висит поверх новых слов.
 */
export function untilSpoken(
	readMs: number,
	lingerMs: number,
	cues: readonly Cue[],
): number {
	const last = lastStartedAtOrBefore(cues, readMs);
	const spoken = cues[last];
	if (!spoken) return readMs;
	const next = cues[last + 1]?.startMs ?? Number.POSITIVE_INFINITY;
	return Math.max(readMs, Math.min(spoken.endMs + lingerMs, next));
}
