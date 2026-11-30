import type { PlayerControl } from "../../../core/ports";
import type { PracticeRunner } from "../../../core/practice/runner";

export const BAR = ".ytp-progress-bar-container";

/**
 * Дальше этого места до конца не пускаем: отпущенный в конце ползунок YouTube сам считает видео
 * законченным, без событий `<video>`, и уходит на следующее (живая проверка 01.12.2026).
 */
const END_MS = 600;
const SETTLE_MS = 50;
const SETTLE_TRIES = 60;

// Нажатие на шкалу — наше, движение мыши остаётся сайту: по нему он рисует превью кадра.
const TAKEN = [
	"mousedown",
	"mouseup",
	"click",
	"dblclick",
	"touchstart",
	"touchend",
] as const;

/** Ползунок YouTube в игре (F16): тянет игра, а не сайт. */
export function createPracticeSeek(deps: {
	container: HTMLElement;
	player: Pick<PlayerControl, "seek" | "currentMs">;
	runner: Pick<PracticeRunner, "scrubbable" | "scrub" | "jump">;
	isAd(): boolean;
	/** Ползунок отпустили, место выбрано. */
	done(): void;
}): { destroy(): void } {
	const { container, player, runner } = deps;
	const video = container.querySelector("video");
	const off = new AbortController();
	const options = { capture: true, signal: off.signal };
	let pointer: number | null = null;

	const take = (event: Event) => {
		event.preventDefault();
		event.stopImmediatePropagation();
	};
	const barOf = ({ target }: Event) =>
		target instanceof Element && container.contains(target)
			? target.closest(BAR)
			: null;
	let bar: Element | null = null;
	const seekTo = (x: number) => {
		const total = (video?.duration ?? 0) * 1000;
		if (!bar || !Number.isFinite(total) || total <= END_MS) return;
		const { left, width } = bar.getBoundingClientRect();
		const share = width ? (x - left) / width : 0;
		const ms = Math.min(total - END_MS, Math.max(0, share * total));
		player.seek(ms);
	};
	const settle = (left: number) => {
		if (off.signal.aborted || pointer !== null) return;
		if (video?.seeking && left > 0) {
			setTimeout(() => settle(left - 1), SETTLE_MS);
			return;
		}
		runner.jump(player.currentMs());
		deps.done();
	};

	window.addEventListener(
		"pointerdown",
		(event) => {
			const found = barOf(event);
			if (!found || deps.isAd()) return;
			take(event);
			if (event.button !== 0 || !runner.scrubbable.peek()) return;
			bar = found;
			pointer = event.pointerId;
			runner.scrub();
			seekTo(event.clientX);
		},
		options,
	);
	window.addEventListener(
		"pointermove",
		(event) => {
			// Прежняя перемотка ещё идёт — эту пропускаем, последнюю сделает отпускание.
			if (event.pointerId === pointer && !video?.seeking) seekTo(event.clientX);
		},
		options,
	);
	for (const type of ["pointerup", "pointercancel"] as const)
		window.addEventListener(
			type,
			(event) => {
				if (event.pointerId !== pointer) return;
				take(event);
				pointer = null;
				if (type === "pointerup" && !deps.isAd()) seekTo(event.clientX);
				setTimeout(() => settle(SETTLE_TRIES), SETTLE_MS);
			},
			options,
		);
	for (const type of TAKEN)
		window.addEventListener(
			type,
			(event) => {
				if (!deps.isAd() && barOf(event)) take(event);
			},
			{ ...options, passive: false },
		);

	return {
		destroy: () => off.abort(),
	};
}
