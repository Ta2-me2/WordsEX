// Таймлайн (F8): что из видео сыграно на 1× и когда — по контрольным точкам кадров.
// Время — абсолютное (`performance.timeOrigin + performance.now()`): его же понимает offscreen.

/** Клип = `[startMs − 250, endMs + 250]`. */
export const CLIP_PAD_MS = 250;
/** Кольцо 30 с минус запас. */
export const WINDOW_MS = 29_000;
/** Расхождение хода видео и часов, которое ещё «тот же кусок». */
export const JITTER_MS = 120;
/** Кусок «идёт», если его последний кадр не старше этого. */
export const LIVE_GAP_MS = 300;
/** Первый кадр после перемотки бывает чуть позже цели. */
export const EDGE_MS = 80;

export interface Point {
	media: number;
	epoch: number;
}

export interface Segment {
	points: Point[];
	live: boolean;
}

export function createTimeline() {
	const segments: Segment[] = [];
	return {
		/** Кадр: `playing` — не на паузе и скорость ровно 1. */
		frame(mediaMs: number, epochMs: number, playing: boolean) {
			const last = segments.at(-1);
			if (!playing) {
				if (last) last.live = false;
				return;
			}
			const p = last?.points.at(-1);
			if (
				last?.live &&
				p &&
				mediaMs >= p.media &&
				Math.abs(mediaMs - p.media - (epochMs - p.epoch)) <= JITTER_MS
			)
				last.points.push({ media: mediaMs, epoch: epochMs });
			else {
				if (last) last.live = false;
				segments.push({
					points: [{ media: mediaMs, epoch: epochMs }],
					live: true,
				});
			}
			const oldest = epochMs - WINDOW_MS;
			for (const seg of segments) {
				let drop = 0;
				while (
					drop < seg.points.length &&
					(seg.points[drop]?.epoch ?? 0) < oldest
				)
					drop++;
				if (drop) seg.points.splice(0, drop);
			}
			for (let i = segments.length - 1; i >= 0; i--)
				if (!segments[i]?.points.length) segments.splice(i, 1);
		},
		segments: (): readonly Segment[] => segments,
	};
}

export type Timeline = ReturnType<typeof createTimeline>;

export interface ClipAsk {
	startMs: number;
	endMs: number;
}

export type Located =
	| {
			kind: "cut";
			fromMs: number;
			toMs: number;
			fromEpoch: number;
			toEpoch: number;
			full: boolean;
	  }
	| { kind: "fail"; reason: string };

/** Абсолютное время для `ms` внутри куска — по ближайшей по `media` контрольной точке. */
function epochOf(points: readonly Point[], ms: number): number {
	let best = points[0];
	if (!best) return 0;
	for (const p of points)
		if (Math.abs(p.media - ms) < Math.abs(best.media - ms)) best = p;
	return best.epoch + (ms - best.media);
}

/** Откуда резать клип фразы: целиком, лучший частичный кусок или отказ. */
export function locate(
	segments: readonly Segment[],
	ask: ClipAsk,
	nowEpoch: number,
): Located {
	const s = Math.max(0, ask.startMs - CLIP_PAD_MS);
	const e = ask.endMs + CLIP_PAD_MS;
	const minEpoch = nowEpoch - WINDOW_MS;
	const pieces = segments
		.map((seg) => {
			const points = seg.points.filter((p) => p.epoch >= minEpoch);
			return {
				points,
				first: points[0]?.media ?? 0,
				last: points.at(-1)?.media ?? 0,
			};
		})
		.filter((piece) => piece.points.length);
	const cut = (
		piece: (typeof pieces)[number],
		from: number,
		to: number,
		full: boolean,
	): Located => ({
		kind: "cut",
		fromMs: from,
		toMs: to,
		fromEpoch: epochOf(piece.points, from),
		toEpoch: epochOf(piece.points, to),
		full,
	});

	for (let i = pieces.length - 1; i >= 0; i--) {
		const piece = pieces[i];
		if (piece && piece.first <= s && piece.last >= e)
			return cut(piece, s, e, true);
	}
	// Начало клипа бывает неполным: первый кадр после перемотки или начало видео.
	let best: {
		piece: (typeof pieces)[number];
		from: number;
		to: number;
	} | null = null;
	for (const piece of pieces) {
		if (piece.first > ask.startMs + EDGE_MS || piece.last < ask.endMs) continue;
		const from = Math.max(piece.first, s);
		const to = Math.min(piece.last, e);
		if (!best || to - from > best.to - best.from) best = { piece, from, to };
	}
	if (best) return cut(best.piece, best.from, best.to, false);
	return {
		kind: "fail",
		reason: "фраза не прозвучала целиком на 1× за последние 30 с",
	};
}
