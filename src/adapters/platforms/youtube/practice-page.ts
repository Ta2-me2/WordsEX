import {
	effect,
	type ReadonlySignal,
	type Signal,
	signal,
} from "@preact/signals";
import type { PlayerControl } from "../../../core/ports";
import {
	createPracticeRunner,
	type PracticeRunner,
} from "../../../core/practice/runner";
import { isLyricTitle } from "../../../core/practice/settings";
import type { PracticePanel } from "../../../core/practice/ui/mount";
import { createPracticeBlur } from "./practice-blur";
import { createPracticeGuard } from "./practice-guard";
import { BAR, createPracticeSeek } from "./practice-seek";

/** «Slower» (F16). */
export const SLOW_RATE = 0.7;

const ATTR = "data-words-ex-practice";
const ON = `html[${ATTR}]`;
const SEEK_ATTR = "data-words-ex-practice-seek";

// Режим страницы одним CSS (Д0, вариант A): плеер в DOM не переносится. Без чёрного фона у плеера
// сквозь поля по бокам видео видна страница.
const CSS = `
${ON} { overflow: hidden !important; }
${ON} :is(#masthead-container, #secondary, #below, ytd-mini-guide-renderer, tp-yt-app-drawer,
	#cinematics-container, ytd-miniplayer, #words-ex-overlay, #words-ex-controls,
	.ytp-fullscreen-button, .ytp-size-button, .ytp-miniplayer-button,
	.ytp-caption-window-container) { display: none !important; }
${ON} #movie_player {
	position: fixed !important; inset: 0 0 auto 0 !important; width: 100vw !important;
	height: 55vh !important; z-index: 3000 !important; border-radius: 0 !important;
	background: #000 !important;
}
${ON} #words-ex-practice-panel {
	position: fixed !important; inset: 55vh 0 0 0 !important; z-index: 3001 !important;
}
${ON} #words-ex-practice-layer {
	position: absolute !important; inset: 0 !important; z-index: 60 !important;
}
${ON} #movie_player.ad-showing > #words-ex-practice-layer { pointer-events: none !important; }
${ON} .ytp-chrome-bottom { z-index: 61 !important; pointer-events: none !important; }
${ON} .ytp-chrome-bottom :not(${BAR} *) { pointer-events: none !important; }
${ON}[${SEEK_ATTR}] .ytp-chrome-bottom ${BAR} { pointer-events: auto !important; }
${ON} .ad-showing .ytp-chrome-bottom, ${ON} .ad-showing .ytp-chrome-bottom * { pointer-events: auto !important; }
${ON} #words-ex-practice-blur {
	position: absolute !important; overflow: hidden !important;
	backdrop-filter: blur(18px);
}
${ON} #words-ex-practice-blur[hidden],
${ON} #movie_player.ad-showing #words-ex-practice-blur { display: none !important; }
${ON} #words-ex-practice-blur-grip {
	position: absolute !important; inset: 0 0 auto !important; height: 12px !important;
	cursor: ns-resize !important;
	background: linear-gradient(rgba(255, 255, 255, 0.6), rgba(255, 255, 255, 0.6))
		center / 40px 4px no-repeat !important;
}`;

/** Игра на странице YouTube (F16): видео сверху, панель под ним; вход и выход без следов. */
export function createPracticePage(deps: {
	container: HTMLElement;
	player: PlayerControl;
	videoId: ReadonlySignal<string | null>;
	/** Игра открыта; тот же сигнал, что у сессии. */
	active: Signal<boolean>;
	/** Почему войти нельзя; можно — `null`. */
	blocked(): string | null;
	notice(text: string): void;
	/** Название видео: по нему размытие включается само. */
	title(): string;
	/** Высота полосы размытия: доля кадра. */
	blurHeight: ReadonlySignal<number>;
	setBlurHeight(value: number): void;
	mountPanel(ctx: {
		onStop(): void;
		runner: PracticeRunner;
		blur: Signal<boolean>;
	}): PracticePanel;
}): { enter(): Promise<void>; exit(): void; slow(on: boolean): void } {
	const { container, player, videoId, active } = deps;
	let entering = false;
	let ad = false;
	// Скорость до замедления, а не на входе: в рекламе она чужая.
	let savedRate: number | null = null;
	let opened: {
		id: string;
		scrollY: number;
		runner: PracticeRunner;
		destroy(): void;
	} | null = null;

	const resize = () => window.dispatchEvent(new Event("resize"));

	const slow = (on: boolean) => {
		if (on && savedRate === null) {
			savedRate = player.rate?.() ?? 1;
			player.setRate?.(SLOW_RATE);
		} else if (!on && savedRate !== null) {
			player.setRate?.(savedRate);
			savedRate = null;
		}
	};

	const leave = (samePage: boolean) => {
		if (!opened) return;
		const { scrollY, runner, destroy } = opened;
		opened = null;
		runner.stop();
		slow(false);
		if (samePage && !ad) player.pause();
		destroy();
		active.value = false;
		// YouTube сам размер видео не пересчитывает (Д0) — и на входе, и на выходе.
		resize();
		if (!samePage) return;
		requestAnimationFrame(() =>
			requestAnimationFrame(() => {
				if (!active.peek()) window.scrollTo(0, scrollY);
			}),
		);
	};
	const exit = () => leave(true);

	const open = (id: string) => {
		const scrollY = window.scrollY;
		const style = document.createElement("style");
		style.id = "words-ex-practice-style";
		style.textContent = CSS;
		document.head.append(style);
		document.documentElement.setAttribute(ATTR, "");
		const layer = document.createElement("div");
		layer.id = "words-ex-practice-layer";
		container.append(layer);
		let panel: PracticePanel | null = null;
		const runner = createPracticeRunner({
			player,
			slow,
			focus: (box) => panel?.focusBox(box),
		});
		runner.setAd(ad);
		const blur = signal(isLyricTitle(deps.title()));
		const mounted = deps.mountPanel({ onStop: exit, runner, blur });
		panel = mounted;
		const strip = createPracticeBlur({
			container,
			layer,
			on: blur,
			hiding: runner.hiding,
			height: deps.blurHeight,
			setHeight: deps.setBlurHeight,
			isAd: () => ad,
		});
		const guard = createPracticeGuard({
			host: mounted.host,
			layer,
			isAd: () => ad,
			onEscape: () => {
				if (!mounted.escape()) exit();
			},
			focus: () => mounted.focus(),
		});
		const seek = createPracticeSeek({
			container,
			player,
			runner,
			isAd: () => ad,
			done: () => mounted.focus(),
		});
		const stopSeek = effect(() => {
			document.documentElement.toggleAttribute(
				SEEK_ATTR,
				runner.scrubbable.value,
			);
		});
		opened = {
			id,
			scrollY,
			runner,
			destroy() {
				stopSeek();
				seek.destroy();
				document.documentElement.removeAttribute(SEEK_ATTR);
				guard.destroy();
				strip.destroy();
				mounted.destroy();
				layer.remove();
				style.remove();
				document.documentElement.removeAttribute(ATTR);
			},
		};
		active.value = true;
		if (!ad) player.pause();
		runner.refreshPlace();
		resize();
		mounted.focus();
	};

	const enter = async () => {
		if (active.peek() || entering) return;
		const why = deps.blocked();
		if (why) return deps.notice(why);
		entering = true;
		try {
			const id = videoId.peek();
			if (document.fullscreenElement)
				await document.exitFullscreen().catch(() => undefined);
			if (id === null || videoId.peek() !== id || deps.blocked()) return;
			open(id);
		} finally {
			entering = false;
		}
	};

	player.onAd?.((on) => {
		ad = on;
		opened?.runner.setAd(on);
	});
	// Подписок не снять: одна на страницу, а игра у каждого входа своя.
	player.onFrame((ms) => opened?.runner.frame(ms));
	const video = container.querySelector("video");
	// На фоне кадров нет: без этого клип доиграл бы до автоперехода.
	video?.addEventListener("timeupdate", () => {
		if (document.hidden && !ad)
			opened?.runner.background(player.currentMs(), player.rate?.() ?? 1);
	});
	player.onExternal(() => opened?.runner.external());
	// Другое видео: страница уже не та, прокрутку не возвращаем.
	document.addEventListener("yt-navigate-start", () => leave(false));
	effect(() => {
		const id = videoId.value;
		if (opened && opened.id !== id) leave(false);
	});
	return { enter, exit, slow };
}
