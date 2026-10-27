import type { NavKey } from "./navigation";

/** Клавиши расширения: навигация F3 и E — включить или выключить это видео (этап 3c). */
export type Key = NavKey | "KeyE";

const KEYS: Record<string, NavKey> = {
	ArrowLeft: "ArrowLeft",
	ArrowRight: "ArrowRight",
	ArrowDown: "ArrowDown",
	ArrowUp: "ArrowUp",
	" ": "Space",
};

function isTyping(event: KeyboardEvent): boolean {
	return event.composedPath().some((node) => {
		if (!(node instanceof HTMLElement)) return false;
		return (
			node.tagName === "INPUT" ||
			node.tagName === "TEXTAREA" ||
			node.isContentEditable
		);
	});
}

/**
 * Клавиши F3 в capture-фазе на window. `handle` возвращает true, если клавиша наша и её надо погасить.
 * Погашенная клавиша гасится и при отпускании: YouTube ставит паузу и play Пробелом по keyup
 * (живая проверка 6b) — иначе он сразу снимает наш play.
 */
export function listenKeys(handle: (key: Key) => boolean): void {
	const held = new Set<string>();
	const swallow = (event: KeyboardEvent) => {
		// H и E — по физической клавише: на русской раскладке `key` = «р» и «у».
		// Правый Shift — пауза и продолжение: всё управление под правой рукой (F3).
		const rightShift = event.code === "ShiftRight";
		const key = rightShift
			? "ShiftRight"
			: event.code === "KeyH" || event.code === "KeyE"
				? event.code
				: KEYS[event.key];
		if (!key || event.ctrlKey || event.metaKey || event.altKey) return false;
		if ((event.shiftKey && !rightShift) || isTyping(event)) return false;
		return key;
	};
	window.addEventListener(
		"keydown",
		(event) => {
			const key = swallow(event);
			if (!key || !handle(key)) return;
			held.add(event.code);
			event.preventDefault();
			event.stopImmediatePropagation();
		},
		true,
	);
	window.addEventListener(
		"keyup",
		(event) => {
			if (!held.delete(event.code)) return;
			event.preventDefault();
			event.stopImmediatePropagation();
		},
		true,
	);
}
