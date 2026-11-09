import type { CollectRequest, CutResult } from "./collect";
import { encodeClip } from "./encode";
import { epochToFrame, levels, type PcmRing, toBase64 } from "./pcm";

// Кольцо PCM (F8): общее у offscreen (звук `tabCapture`) и страницы (звук `getDisplayMedia`, 27j).

export type RingCut = Extract<CollectRequest, { op: "ring-cut" }>;

export interface RingHeld {
	ctx: AudioContext;
	ring: PcmRing;
	cleanup: (() => void)[];
}

const epochNow = () => performance.timeOrigin + performance.now();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Клип фразы из кольца: границы — по времени эпохи, звук — m4a или WAV. */
export async function cutRing(
	current: RingHeld | null,
	req: RingCut,
): Promise<CutResult> {
	if (!current) return { ok: false, error: "кольцо не открыто" };
	try {
		const { ctx, ring } = current;
		const anchor = { ctxS: ctx.currentTime, epochMs: epochNow() };
		const from = epochToFrame(
			anchor,
			req.fromEpoch,
			ctx.sampleRate,
			req.fromShiftMs,
		);
		const to = epochToFrame(anchor, req.toEpoch, ctx.sampleRate, req.toShiftMs);
		// Конец клипа может быть в ближайшем будущем: звук приходит в кольцо с задержкой.
		const deadline = Date.now() + 2000;
		while (ring.end < to && Date.now() < deadline) await sleep(50);
		const pcm = ring.read(from, to);
		if (!pcm)
			return {
				ok: false,
				error:
					from < ring.start
						? `вышло из буфера: начало клипа на ${Math.round(((ring.start - from) / ctx.sampleRate) * 1000)} мс раньше начала кольца (в кольце ${(ring.end / ctx.sampleRate).toFixed(1)} с)`
						: `нет звука до конца фразы (не хватает ${Math.round(((to - ring.end) / ctx.sampleRate) * 1000)} мс)`,
			};
		const { peak, rms } = levels(pcm);
		const encoded = await encodeClip(pcm, ctx.sampleRate, false);
		return {
			ok: true,
			sampleRate: ctx.sampleRate,
			seconds: encoded.clip.seconds,
			peak,
			rms,
			codec: encoded.clip.ext,
			bytes: encoded.clip.bytes.length,
			clip: toBase64(encoded.clip.bytes),
		};
	} catch (error) {
		return { ok: false, error: String(error) };
	}
}

/** Закрыть кольцо: дорожки, узлы, контекст. */
export async function closeRing(current: RingHeld | null) {
	if (!current) return;
	for (const run of current.cleanup) run();
	await current.ctx.close().catch(() => undefined);
}
