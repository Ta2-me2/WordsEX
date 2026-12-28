import type { NavKey } from "./navigation";

/**
 * Клавиши расширения: навигация F3, E — режимы только этого видео (этап 27), `<` и `>` — на 5 с
 * назад и вперёд.
 */
export type Key = NavKey | "KeyE" | SkipKey;

/** `<` и `>` — слева от правого Shift: место одно на всех раскладках, хотя подписи разные. */
export type SkipKey = "Comma" | "Period";

/** Держат `<` или `>`: перемотка не чаще — плеер Netflix не успевает за автоповтором. */
const SKIP_REPEAT_MS = 200;

const CODES: Record<string, Key> = {
	ShiftRight: "ShiftRight",
	KeyE: "KeyE",
	Comma: "Comma",
	Period: "Period",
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

/** Клавиша Words EX или `null`: чужая, с модификатором или в поле ввода. */
export function keyOf(event: KeyboardEvent): Key | null {
	// E, `<` и `>` — по физической клавише: на русской раскладке это «у», «б» и «ю». С Shift `<` и `>`
	// остаются сайту: у YouTube это скорость.
	// Правый Shift — пауза и продолжение: всё управление под правой рукой (F3).
	const rightShift = event.code === "ShiftRight";
	const key = CODES[event.code] ?? KEYS[event.key];
	if (!key || event.ctrlKey || event.metaKey || event.altKey) return null;
	if ((event.shiftKey && !rightShift) || isTyping(event)) return null;
	return key;
}

/**
 * Клавиши F3 в capture-фазе на window. `handle` возвращает true, если клавиша наша и её надо погасить.
 * Погашенная клавиша гасится и при отпускании: YouTube ставит паузу и play Пробелом по keyup
 * (живая проверка 6b) — иначе он сразу снимает наш play.
 */
export function listenKeys(handle: (key: Key) => boolean): void {
	const held = new Set<string>();
	let skippedAt = 0;
	// Автоповтор, который гасим без действия.
	const idle = (event: KeyboardEvent, key: Key) => {
		if (!event.repeat || !held.has(event.code)) return false;
		if (key === "Comma" || key === "Period")
			return event.timeStamp - skippedAt < SKIP_REPEAT_MS;
		// ↑ держат — это одно нажатие: иначе подсказка с каждым повтором уходила бы на фразу назад.
		return key === "ArrowUp";
	};
	window.addEventListener(
		"keydown",
		(event) => {
			const key = keyOf(event);
			if (!key) return;
			if (!idle(event, key)) {
				if (!handle(key)) return;
				skippedAt = event.timeStamp;
			}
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
