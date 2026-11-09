import type { PlayerChrome } from "../../../core/ports";
import { insetOf, watchInset } from "../controls-inset";

// Разметка панели снята с живой серии 26.10.2026 (tests/fixtures/netflix-page.html).
// Кнопки лежат в обёртках, между ними — распорки; классы хешированные, поэтому копируем их у соседей.
// Кнопка полноэкранного режима: `control-fullscreen-enter`, на весь экран — `-exit`.
const ANCHOR = '[data-uia^="control-fullscreen"]';
// Нижняя панель: ползунок и кнопки. Спрятанную Netflix убирает из DOM целиком.
const BOTTOM = ".watch-video--bottom-controls-container";

export interface NetflixChrome extends PlayerChrome {
	/** Другой фильм — новый плеер (живая проверка 5a): кнопка переезжает в его панель. */
	moveTo(root: HTMLElement): void;
}

/** Кнопка Words EX — крайняя справа, после полноэкранного режима, через распорку (F2, этап 27). */
export function createNetflixChrome(initial: HTMLElement): NetflixChrome {
	let root = initial;
	let replace = () => {};
	let reinset = () => {};
	let reask = () => {};
	return {
		moveTo(next) {
			root = next;
			replace();
			reinset();
			reask();
		},
		placeButton(button) {
			const slot = document.createElement("div");
			const gap = document.createElement("div");
			const icon = document.createElement("div");
			icon.setAttribute("role", "presentation");
			const svg = button.querySelector("svg");
			if (svg) icon.append(svg);
			button.append(icon);
			slot.append(button);
			const place = () => {
				if (slot.isConnected) return;
				const anchor = root.querySelector<HTMLElement>(ANCHOR);
				const anchorSlot = anchor?.parentElement;
				if (!anchor || !anchorSlot?.parentElement) return;
				slot.className = anchorSlot.className;
				button.className = anchor.className;
				icon.className = anchor.firstElementChild?.className ?? "";
				const spacer = anchorSlot.previousElementSibling;
				if (spacer instanceof HTMLElement) {
					gap.className = spacer.className;
					gap.style.cssText = spacer.style.cssText;
				}
				anchorSlot.after(gap, slot);
			};
			// Netflix убирает панель, когда она прячется, и рисует заново при движении мыши.
			const observer = new MutationObserver(place);
			const watch = () => {
				observer.disconnect();
				observer.observe(root, { childList: true, subtree: true });
				place();
			};
			replace = () => {
				slot.remove();
				watch();
			};
			watch();
		},
		onControls(cb) {
			const changed = watchInset(
				() =>
					insetOf(root, root.querySelector(BOTTOM)?.firstElementChild ?? null),
				cb,
			);
			const mutations = new MutationObserver(changed);
			const resize = new ResizeObserver(changed);
			reinset = () => {
				mutations.disconnect();
				resize.disconnect();
				mutations.observe(root, { childList: true, subtree: true });
				resize.observe(root);
				changed();
			};
			reinset();
		},
		// Плашки — прямо над панелью или над «Следующей серией» (27j); ничего нет — у низа.
		onAskSpace(cb) {
			const changed = watchInset(
				() =>
					Math.max(
						insetOf(
							root,
							root.querySelector(BOTTOM)?.firstElementChild ?? null,
						),
						insetOf(root, root.querySelector(END_BUTTONS)),
					),
				cb,
			);
			const mutations = new MutationObserver(changed);
			const resize = new ResizeObserver(changed);
			reask = () => {
				mutations.disconnect();
				resize.disconnect();
				mutations.observe(root, { childList: true, subtree: true });
				resize.observe(root);
				changed();
			};
			reask();
		},
	};
}

/**
 * Netflix показывает свои кнопки конца серии (27j): «Следующая серия» в титрах и «Смотреть титры».
 * Селекторы — по `data-uia`, как остальные; живой сайт их может переименовать — тогда запись
 * предложится по времени, за 30 с до конца (`episodeEnded`).
 */
const END_BUTTONS = [
	'[data-uia^="next-episode-seamless-button"]',
	'[data-uia="watch-credits-seamless-button"]',
	'[data-uia*="next-episode"]',
].join(", ");

export const netflixEndShown = () =>
	document.querySelector(END_BUTTONS) !== null;
