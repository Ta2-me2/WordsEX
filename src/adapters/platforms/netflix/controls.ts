import type { PlayerChrome } from "../../../core/ports";

// Разметка панели снята с живой серии 26.10.2026 (tests/fixtures/netflix-page.html).
// Кнопки лежат в обёртках, между ними — распорки; классы хешированные, поэтому копируем их у соседей.
const ANCHOR = '[data-uia="control-audio-subtitle"]';

/** Кнопка Words EX — перед кнопкой «Аудио и субтитры» (F2). */
export function createNetflixChrome(root: HTMLElement): PlayerChrome {
	return {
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
			place();
			// Netflix убирает панель, когда она прячется, и рисует заново при движении мыши.
			new MutationObserver(place).observe(root, {
				childList: true,
				subtree: true,
			});
		},
	};
}
