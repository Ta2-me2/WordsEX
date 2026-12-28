// Место подсказки (этап 37): рядом с тем, куда нажимать, и не поверх него.

export interface Box {
	left: number;
	right: number;
	top: number;
	bottom: number;
}

export interface Spot {
	x: number;
	y: number;
	/** Луч от подсказки к цели: где начинается и какой длины. */
	beam: { x: number; y: number; length: number } | null;
}

const EDGE = 16;
/** Место окошка слова над субтитрами. */
const ROOM = 98;
const GAP = 20;
/** Выше — шапка с полосками, названием шага и режимами. */
const CORNER_TOP = 14;

export function placeHint(input: {
	view: { width: number; height: number };
	hint: { width: number; height: number };
	/** Низ шапки. */
	head: number;
	target: Box | null;
	/** Субтитры, если они на экране. */
	cue: Box | null;
	/** Открытое окошко слова. */
	pop: Box | null;
	/** Высокое окошко сбоку от подсказки: ответ ИИ или меню. */
	panel: Box | null;
	place?: "side" | "corner";
	room?: boolean;
	ring?: boolean;
	/** Значки расширений Chrome — слева (Chrome справа налево). */
	mirrored?: boolean;
}): Spot {
	const { view, hint, target, cue, pop, panel } = input;
	const within = (x: number, y: number, beam: Spot["beam"] = null): Spot => ({
		x: Math.round(Math.min(view.width - hint.width - EDGE, Math.max(EDGE, x))),
		y: Math.round(
			Math.min(view.height - hint.height - EDGE, Math.max(EDGE, y)),
		),
		beam,
	});
	if (input.place === "corner")
		return within(
			input.mirrored ? EDGE : view.width - hint.width - EDGE,
			CORNER_TOP + 62,
		);
	const beside = panel ?? (input.place === "side" ? target : null);
	if (beside) {
		const y = Math.max(
			beside.top,
			(beside.top + beside.bottom - hint.height) / 2,
		);
		const right = beside.right + 18;
		const left = beside.left - 18 - hint.width;
		if (right + hint.width < view.width - EDGE) return within(right, y);
		if (left >= EDGE) return within(left, y);
		return within(EDGE, beside.top - hint.height - 14);
	}
	const middle = target ? (target.left + target.right) / 2 : view.width / 2;
	const x = middle - hint.width / 2;
	// Значок в углу, а субтитры не мешают: подсказка прямо над ним.
	const free = target && (!cue || cue.right < target.left - hint.width);
	const floor = Math.min(
		view.height * 0.66,
		(cue?.top ?? view.height) - (input.room ? ROOM : GAP),
		(pop?.top ?? view.height) - 14,
	);
	let y = free ? target.top - 56 - hint.height : floor - hint.height;
	let above = true;
	if (y < input.head && cue) {
		y = Math.min(cue.bottom + 18, view.height - hint.height - 90);
		above = false;
	}
	const spot = within(x, y);
	if (!target || !above || pop) return spot;
	const from = spot.y + hint.height + 5;
	const length = target.top - from - (input.ring ? 9 : 5);
	return length > 9
		? { ...spot, beam: { x: middle - 1, y: from, length } }
		: spot;
}
