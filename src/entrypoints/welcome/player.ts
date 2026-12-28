import { type ReadonlySignal, signal } from "@preact/signals";
import type { PlayerControl } from "../../core/ports";

// Плеер знакомства (этап 37): ролик нарисован, `<video>` нет — часы идут по кадрам страницы. Вкладку
// спрятали — кадров нет, и ролик стоит.

export interface DemoPlayer extends PlayerControl {
	playing: ReadonlySignal<boolean>;
	/** Перемотка шага: для субтитров — чужая, как ползунок сайта. */
	jump(ms: number): void;
}

/** Кадр после паузы страницы не прыгает: не больше этого за раз. */
const MAX_STEP_MS = 100;

export function createDemoPlayer(
	durationMs: number,
	/** Куда возвращаться с конца. */
	loopMs: number,
	nextFrame: (cb: (now: number) => void) => unknown = requestAnimationFrame,
): DemoPlayer {
	const playing = signal(true);
	const frames: ((ms: number) => void)[] = [];
	const externals: (() => void)[] = [];
	const external = () => {
		for (const cb of externals) cb();
	};
	let ms = 0;
	let last: number | null = null;
	// На паузе кадр приходит только после перемотки — как у настоящего видео.
	let moved = true;
	const frame = (now: number) => {
		const step = last === null ? 0 : Math.min(MAX_STEP_MS, now - last);
		last = now;
		if (playing.peek() && step > 0) {
			ms += step;
			moved = true;
			if (ms >= durationMs) {
				ms = loopMs;
				external();
			}
		}
		if (moved) {
			moved = false;
			for (const cb of frames) cb(ms);
		}
		nextFrame(frame);
	};
	nextFrame(frame);
	const seek = (to: number) => {
		ms = Math.min(durationMs - 1, Math.max(0, to));
		moved = true;
	};
	return {
		playing,
		currentMs: () => ms,
		paused: () => !playing.peek(),
		durationMs: () => durationMs,
		seek,
		play: () => {
			playing.value = true;
		},
		pause: () => {
			playing.value = false;
		},
		onFrame: (cb) => void frames.push(cb),
		onExternal: (cb) => void externals.push(cb),
		jump(to) {
			seek(to);
			external();
		},
	};
}
