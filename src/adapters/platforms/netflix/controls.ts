import type { PlayerChrome } from "../../../core/ports";

// Разметка панели снята с живой серии 26.10.2026 (tests/fixtures/netflix-page.html).
// Кнопки лежат в обёртках, между ними — распорки; классы хешированные, поэтому копируем их у соседей.
const ANCHOR = '[data-uia="control-audio-subtitle"]';

export interface NetflixChrome extends PlayerChrome {
	/** Другой фильм — новый плеер (живая проверка 5a): кнопка переезжает в его панель. */
	moveTo(root: HTMLElement): void;
}

/** Кнопка Words EX — перед кнопкой «Аудио и субтитры» (F2). */
export function createNetflixChrome(initial: HTMLElement): NetflixChrome {
	let root = initial;
	let replace = () => {};
	return {
		moveTo(next) {
			root = next;
			replace();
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
				anchorSlot.before(slot, gap);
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
	};
}
