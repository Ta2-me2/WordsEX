import type { Cue } from "./cues";
import { localDecimal, t } from "./i18n";
import type { PlayerControl } from "./ports";

// Сдвиг субтитров относительно видео (этап Л5, F15): свой файл часто не совпадает по времени с
// версией видео на сайте. Реплики не меняются — ядро видит «время субтитров» = время видео − сдвиг.
// Так id реплик, ключи перевода, дневник и слова остаются прежними, перевод из кэша годен.

/** Шаг кнопок «раньше» и «позже», мс. */
export const OFFSET_STEP_MS = 500;
/** Предел сдвига в обе стороны, мс. */
export const OFFSET_MAX_MS = 600_000;

/** Целые мс в пределах ±`OFFSET_MAX_MS`; не число — 0. */
export function clampOffset(ms: number): number {
	if (!Number.isFinite(ms)) return 0;
	const rounded = Math.round(ms);
	return Math.max(-OFFSET_MAX_MS, Math.min(OFFSET_MAX_MS, rounded)) || 0;
}

/** «Эта реплика звучит сейчас»: сдвиг, при котором начало реплики совпадает с временем видео. */
export const alignOffset = (videoMs: number, cueStartMs: number): number =>
	clampOffset(videoMs - cueStartMs);

/**
 * Плеер во «времени субтитров»: `offsetMs() > 0` — субтитры позже видео. Сдвиг читается при каждом
 * вызове: кнопки в панели меняют его на ходу.
 */
export function shiftPlayer(
	player: PlayerControl,
	offsetMs: () => number,
): PlayerControl {
	const onAd = player.onAd?.bind(player);
	return {
		currentMs: () => player.currentMs() - offsetMs(),
		paused: () => player.paused(),
		seek: (ms) => player.seek(Math.max(0, ms + offsetMs())),
		play: () => player.play(),
		pause: () => player.pause(),
		onFrame: (cb) => player.onFrame((mediaMs) => cb(mediaMs - offsetMs())),
		onExternal: (cb) => player.onExternal(cb),
		...(onAd && { onAd }),
	};
}

/**
 * Реплики вокруг `ms` для «эта реплика звучит сейчас»: `around` до, последняя начавшаяся и `around`
 * после. До первой реплики — первые `around + 1`. `now` — реплика идёт в момент `ms`.
 */
export function nearCues(
	cues: readonly Cue[],
	ms: number,
	around = 3,
): { cue: Cue; now: boolean }[] {
	let index = -1;
	for (let i = 0; i < cues.length; i++) {
		if ((cues[i]?.startMs ?? 0) <= ms) index = i;
		else break;
	}
	const from = index < 0 ? 0 : Math.max(0, index - around);
	const to = index < 0 ? around + 1 : index + around + 1;
	return cues.slice(from, to).map((cue) => ({
		cue,
		now: cue.startMs <= ms && ms <= cue.endMs,
	}));
}

/** Сдвиг для панели: `+1.5 s`, `−0.5 s` (по-русски — `+1,5 с`), ноль — `0 s`. */
export function formatOffset(ms: number): string {
	if (!ms) return t("0 s");
	const sign = ms > 0 ? "+" : "−";
	const seconds = (Math.abs(ms) / 1000).toFixed(1);
	return `${sign}${t("{seconds} s", { seconds: localDecimal(seconds) })}`;
}
