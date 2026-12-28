import type { PlayerControl } from "../../../core/ports";
import { onVideoFrame } from "../frames";
import type { PlayerOp } from "./bridge";

// Netflix выполняет перемотку сам: пока плеер её доводит, `<video>` шлёт свои seeking и play
// (живая проверка 2b: подсмотр сбрасывался сразу после показа). Всё в этом окне после нашей команды — наше.
const OWN_WINDOW_MS = 1500;
// Если видео ещё не загружено, перемотка доходит до `<video>` через секунды (живая проверка: до 3,5 с).
// Поэтому seeking в нашу цель — наш всегда, и окно отсчитывается заново от него.
const OWN_SEEK_TOLERANCE_MS = 250;
// Пока перемотка не дошла, видео играет со старого места: эти кадры навигации не нужны,
// иначе пауза встанет по старой позиции. Дошла — seeking или кадр рядом с целью
// (живая проверка: seeking в цель приходит не всегда). Предохранитель — если так и не дошла.
const SEEK_IN_FLIGHT_MAX_MS = 10_000;

/**
 * Управление плеером Netflix (F1). Перемотка, play и pause уходят командой в MAIN,
 * к внутреннему API плеера: запись `video.currentTime` роняет плеер (M7375).
 * Время и кадры читаем с `<video>` — чтение безопасно.
 */
export interface NetflixPlayerControl extends PlayerControl {
	/** Новая серия — новый `<video>` (живая проверка 3b): события и кадры читаем с него. */
	setVideo(video: HTMLVideoElement): void;
}

export function createNetflixPlayer(
	initial: HTMLVideoElement,
	send: (op: PlayerOp, ms?: number) => void,
	now: () => number = Date.now,
): NetflixPlayerControl {
	let video = initial;
	const frameCbs: ((mediaMs: number) => void)[] = [];
	let ownUntil = 0;
	let pendingSeekMs: number | null = null;
	let inFlightUntil = 0;
	let lastCommand = Number.NEGATIVE_INFINITY;
	const externalCbs: (() => void)[] = [];
	const atTarget = (ms: number) =>
		pendingSeekMs !== null &&
		Math.abs(ms - pendingSeekMs) <= OWN_SEEK_TOLERANCE_MS;
	const landed = () => {
		ownUntil = now() + OWN_WINDOW_MS;
		inFlightUntil = 0;
	};
	const onVideoEvent = (event: Event) => {
		if (event.target !== video) return;
		const ms = video.currentTime * 1000;
		if (event.type === "seeking" && atTarget(ms)) return landed();
		if (now() <= ownUntil) {
			if (import.meta.env.DEV && event.type === "seeking")
				console.info(
					`[Words EX] seeking не в цель: ${Math.round(ms)} мс, цель ${pendingSeekMs}`,
				);
			return;
		}
		pendingSeekMs = null;
		inFlightUntil = 0;
		if (import.meta.env.DEV)
			console.info(
				`[Words EX] внешнее ${event.type} на ${Math.round(ms)} мс, через ${Math.round(now() - lastCommand)} мс после команды`,
			);
		for (const cb of externalCbs) cb();
	};
	const bind = (next: HTMLVideoElement) => {
		video = next;
		pendingSeekMs = null;
		inFlightUntil = 0;
		next.addEventListener("seeking", onVideoEvent);
		next.addEventListener("play", onVideoEvent);
		onVideoFrame(next, (mediaMs) => {
			// Кадры старого `<video>` после смены серии в навигацию не идут.
			if (next !== video) return;
			if (now() <= inFlightUntil) {
				if (!atTarget(mediaMs)) return;
				landed();
			}
			for (const cb of frameCbs) cb(mediaMs);
		});
	};
	bind(initial);

	const command = (op: PlayerOp, ms?: number) => {
		lastCommand = now();
		if (op === "seek") {
			pendingSeekMs = ms ?? null;
			inFlightUntil = lastCommand + SEEK_IN_FLIGHT_MAX_MS;
		}
		if (op !== "pause") ownUntil = lastCommand + OWN_WINDOW_MS;
		if (ms === undefined) send(op);
		else send(op, ms);
	};

	return {
		currentMs: () => video.currentTime * 1000,
		// Чтение `<video>` безопасно; пауза и play — только через API плеера.
		paused: () => video.paused,
		durationMs: () => video.duration * 1000,
		seek: (ms) => command("seek", ms),
		play: () => command("play"),
		pause: () => command("pause"),
		onFrame: (cb) => void frameCbs.push(cb),
		onExternal: (cb) => void externalCbs.push(cb),
		setVideo: (next) => {
			if (next !== video) bind(next);
		},
	};
}
