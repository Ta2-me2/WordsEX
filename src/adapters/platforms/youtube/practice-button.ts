import { effect, type ReadonlySignal } from "@preact/signals";
import { t } from "../../../core/i18n";
import { isolate } from "../../../core/overlay/power";

const POLL_MS = 300;
/** Уже этого надпись сбросила бы весь ряд YouTube на строку ниже (живая проверка 30.11.2026). */
const WIDE_PX = 900;

const ICON = `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>`;

const CSS = `
#words-ex-practice {
	all: unset; box-sizing: border-box; flex: none; display: inline-flex; align-items: center;
	justify-content: center; gap: 6px; height: 40px; padding: 0 16px; margin-left: 8px;
	border-radius: 20px; cursor: pointer; font: 500 14px/40px Roboto, Arial, sans-serif;
	white-space: nowrap; color: #0f0f0f; background: rgba(0, 0, 0, 0.05);
}
#words-ex-practice:hover { background: rgba(0, 0, 0, 0.1); }
#words-ex-practice:focus-visible { outline: 2px solid currentColor; }
html[dark] #words-ex-practice { color: #f1f1f1; background: rgba(255, 255, 255, 0.1); }
html[dark] #words-ex-practice:hover { background: rgba(255, 255, 255, 0.2); }
#words-ex-practice[data-compact] { width: 40px; padding: 0; }
#words-ex-practice[data-compact] span { display: none; }`;

/** Кнопка Practice в ряду лайка и «Share» (F16). */
export function mountPracticeButton(deps: {
	visible: ReadonlySignal<boolean>;
	/** Игра открыта: ряд скрыт, кнопку не трогаем. */
	active: ReadonlySignal<boolean>;
	onClick(): void;
}): void {
	const style = document.createElement("style");
	style.id = "words-ex-practice-button-style";
	style.textContent = CSS;
	document.head.append(style);

	const button = document.createElement("button");
	button.type = "button";
	button.id = "words-ex-practice";
	button.innerHTML = `${ICON}<span>Practice</span>`;
	effect(() => {
		const label = t(
			"Practice: write what you hear",
			"Practice: пиши, что слышишь",
		);
		button.setAttribute("aria-label", label);
		button.title = label;
	});
	isolate(button);
	button.addEventListener("click", () => deps.onClick());

	// Без `resize` YouTube не пересчитает ряд: «…» уехала бы за его край.
	const relayout = () => {
		if (!document.fullscreenElement) window.dispatchEvent(new Event("resize"));
	};
	const place = (visible: boolean) => {
		if (deps.active.peek()) return;
		if (!visible) {
			const seen = button.offsetParent !== null;
			button.remove();
			if (seen) relayout();
			return;
		}
		const row = [
			...document.querySelectorAll<HTMLElement>(
				"ytd-watch-metadata #top-level-buttons-computed",
			),
		].find((el) => el.offsetParent !== null);
		if (!row) return;
		const compact =
			(row.closest("ytd-watch-metadata")?.clientWidth ?? 0) < WIDE_PX;
		const moved = button.parentElement !== row;
		const changed = button.hasAttribute("data-compact") !== compact;
		if (changed) button.toggleAttribute("data-compact", compact);
		// Место в ряду не удерживаем: только возвращаем, если YouTube кнопку убрал.
		if (moved) row.append(button);
		if (moved || changed) relayout();
	};
	effect(() => place(deps.visible.value));
	// Опрос, а не MutationObserver: ряд перерисовывается часто.
	setInterval(() => place(deps.visible.peek()), POLL_MS);
}
