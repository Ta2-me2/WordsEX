import type { NavKey } from "./navigation";

/**
 * Клавиши расширения: навигация F3, E — режимы только этого видео (этап 27).
 */
export type Key = NavKey | "KeyE";

const CODES: Record<string, Key> = {
	ShiftRight: "ShiftRight",
	KeyE: "KeyE",
};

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
	// Автоповтор, который гасим без действия.
	const idle = (event: KeyboardEvent, key: Key) => {
		if (!event.repeat || !held.has(event.code)) return false;
		// ↑ держат — это одно нажатие: иначе подсказка с каждым повтором уходила бы на фразу назад.
		return key === "ArrowUp";
	};
	const swallow = (event: KeyboardEvent) => {
		// E — по физической клавише: на русской раскладке это «у».
		// Правый Shift — пауза и продолжение: всё управление под правой рукой (F3).
		const rightShift = event.code === "ShiftRight";
		const key = CODES[event.code] ?? KEYS[event.key];
		if (!key || event.ctrlKey || event.metaKey || event.altKey) return false;
		if ((event.shiftKey && !rightShift) || isTyping(event)) return false;
		return key;
	};
	window.addEventListener(
		"keydown",
		(event) => {
			const key = swallow(event);
			if (!key) return;
			if (!idle(event, key) && !handle(key)) return;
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
