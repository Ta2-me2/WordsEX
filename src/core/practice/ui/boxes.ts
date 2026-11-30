/** Клетки фразы на экране: кто где и в какой пишут. */
export interface Boxes {
	/** Возвращает снятие с учёта. */
	register(index: number, el: HTMLTextAreaElement): () => void;
	/** Сразу, внутри нажатия: иначе быстрые буквы попадут в прежнюю клетку. */
	focus(index: number, caret: "start" | "end"): boolean;
	/** Последняя клетка с фокусом: её помним и без самой клетки (реклама). */
	readonly active: number | null;
	clear(): void;
}

export function createBoxes(): Boxes {
	const fields = new Map<number, HTMLTextAreaElement>();
	let active: number | null = null;
	return {
		register(index, el) {
			fields.set(index, el);
			const onFocus = () => {
				active = index;
			};
			el.addEventListener("focus", onFocus);
			return () => {
				el.removeEventListener("focus", onFocus);
				// Клетка новой фразы могла встать раньше, чем сняли старую.
				if (fields.get(index) === el) fields.delete(index);
			};
		},
		focus(index, caret) {
			const el = fields.get(index);
			if (!el) return false;
			el.focus({ preventScroll: true });
			const at = caret === "end" ? el.value.length : 0;
			el.setSelectionRange(at, at);
			return true;
		},
		clear() {
			active = null;
		},
		get active() {
			return active;
		},
	};
}
