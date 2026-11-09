// Мышь идёт к попапу слова (27j), как в меню macOS: треугольник от прежней точки мыши до
// ближнего к словам края попапа. Попала новая точка в него — мышь целится в попап, и задетое по
// пути слово попап не переключает. Иначе — человек ведёт по словам, попап переезжает сразу.

export interface Point {
	x: number;
	y: number;
}

/** Запас по бокам попапа, px: в узкий попап по диагонали тоже попадают. */
const SLACK_PX = 12;

const cross = (a: Point, b: Point, c: Point) =>
	(b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

/** Точка `p` в треугольнике `a b c` (включая стороны). */
export function inTriangle(p: Point, a: Point, b: Point, c: Point): boolean {
	const d1 = cross(a, b, p);
	const d2 = cross(b, c, p);
	const d3 = cross(c, a, p);
	const neg = d1 < 0 || d2 < 0 || d3 < 0;
	const pos = d1 > 0 || d2 > 0 || d3 > 0;
	return !(neg && pos);
}

/**
 * Мышь из `from` в `to` целится в попап `pop`. `below` — попап под словами (плашка вверху
 * плеера): ближний край — верхний.
 */
export function aimsAt(
	from: Point,
	to: Point,
	pop: { left: number; right: number; top: number; bottom: number },
	below = false,
): boolean {
	if (from.x === to.x && from.y === to.y) return false;
	const y = below ? pop.top : pop.bottom;
	return inTriangle(
		to,
		from,
		{ x: pop.left - SLACK_PX, y },
		{ x: pop.right + SLACK_PX, y },
	);
}
