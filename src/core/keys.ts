import type { NavKey } from "./navigation";

const KEYS: Record<string, NavKey> = {
	ArrowLeft: "ArrowLeft",
	ArrowRight: "ArrowRight",
	ArrowDown: "ArrowDown",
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

/** Клавиши F3 в capture-фазе на window. `handle` возвращает true, если клавиша наша и её надо погасить. */
export function listenKeys(handle: (key: NavKey) => boolean): void {
	const swallow = (event: KeyboardEvent) => {
		// H — по физической клавише: на русской раскладке `key` = «р».
		const key = event.code === "KeyH" ? "KeyH" : KEYS[event.key];
		if (!key || event.ctrlKey || event.metaKey || event.altKey) return false;
		if (event.shiftKey || isTyping(event)) return false;
		return key;
	};
	window.addEventListener(
		"keydown",
		(event) => {
			const key = swallow(event);
			if (!key || !handle(key)) return;
			event.preventDefault();
			event.stopImmediatePropagation();
		},
		true,
	);
}
