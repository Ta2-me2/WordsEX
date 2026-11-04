// PCM (F8): чистые функции без браузера. Клип — моно, `Float32Array` в диапазоне −1…1.

export const WAV_RATE = 16_000;

/** Среднее каналов; всегда новый массив. */
export function downmix(channels: readonly Float32Array[]): Float32Array {
	const first = channels[0];
	if (!first) return new Float32Array(0);
	if (channels.length === 1) return first.slice();
	const out = new Float32Array(first.length);
	for (const channel of channels)
		for (let i = 0; i < out.length; i++)
			out[i] = (out[i] ?? 0) + (channel[i] ?? 0);
	for (let i = 0; i < out.length; i++) out[i] = (out[i] ?? 0) / channels.length;
	return out;
}

/** Копит до `frames` кадров, лишнее отбрасывает. */
export class PcmCollector {
	private readonly buffer: Float32Array;
	private length = 0;

	constructor(frames: number) {
		this.buffer = new Float32Array(frames);
	}

	push(chunk: Float32Array) {
		const room = this.buffer.length - this.length;
		if (room <= 0) return;
		this.buffer.set(chunk.subarray(0, room), this.length);
		this.length += Math.min(chunk.length, room);
	}

	get full(): boolean {
		return this.length >= this.buffer.length;
	}

	take(): Float32Array {
		return this.buffer.slice(0, this.length);
	}
}

export function levels(pcm: Float32Array): { peak: number; rms: number } {
	if (!pcm.length) return { peak: 0, rms: 0 };
	let peak = 0;
	let sum = 0;
	for (const s of pcm) {
		peak = Math.max(peak, Math.abs(s));
		sum += s * s;
	}
	return { peak, rms: Math.sqrt(sum / pcm.length) };
}

/** Линейная интерполяция. */
export function resample(
	pcm: Float32Array,
	from: number,
	to: number,
): Float32Array {
	if (from === to) return pcm.slice();
	const length = Math.round((pcm.length * to) / from);
	const out = new Float32Array(length);
	const step = from / to;
	for (let i = 0; i < length; i++) {
		const at = i * step;
		const i0 = Math.min(Math.floor(at), pcm.length - 1);
		const i1 = Math.min(i0 + 1, pcm.length - 1);
		const frac = at - i0;
		out[i] = (pcm[i0] ?? 0) * (1 - frac) + (pcm[i1] ?? 0) * frac;
	}
	return out;
}

/** WAV: заголовок на 44 байта, PCM 16 бит, моно. */
export function wavBytes(pcm: Float32Array, sampleRate: number): Uint8Array {
	const size = pcm.length * 2;
	const bytes = new Uint8Array(44 + size);
	const view = new DataView(bytes.buffer);
	const text = (at: number, s: string) => {
		for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i));
	};
	text(0, "RIFF");
	view.setUint32(4, 36 + size, true);
	text(8, "WAVE");
	text(12, "fmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	text(36, "data");
	view.setUint32(40, size, true);
	pcm.forEach((raw, i) => {
		const s = Math.max(-1, Math.min(1, raw));
		view.setInt16(
			44 + i * 2,
			Math.round(s < 0 ? s * 0x8000 : s * 0x7fff),
			true,
		);
	});
	return bytes;
}

const CHUNK = 0x8000;

export function toBase64(bytes: Uint8Array): string {
	let text = "";
	for (let i = 0; i < bytes.length; i += CHUNK)
		text += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
	return btoa(text);
}

export function fromBase64(text: string): Uint8Array {
	const raw = atob(text);
	const out = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
	return out;
}

/** Кольцо моно-PCM (F8, стратегия A): последние `capacity` кадров по абсолютным номерам кадров. */
export class PcmRing {
	private readonly data: Float32Array;
	private written = 0;

	constructor(private readonly capacity: number) {
		this.data = new Float32Array(capacity);
	}

	/** Номер кадра после последнего записанного; 0 — пусто. */
	get end(): number {
		return this.written;
	}

	/** Самый старый кадр, который ещё в кольце. */
	get start(): number {
		return Math.max(0, this.written - this.capacity);
	}

	/** Кусок с кадра `frame`. Дыра до него — тишина, перекрытие с записанным отбрасывается. */
	write(frame: number, chunk: Float32Array): void {
		let at = frame;
		let from = 0;
		if (at < this.written) {
			from = this.written - at;
			at = this.written;
		}
		if (from >= chunk.length) return;
		if (at - this.written >= this.capacity) {
			this.data.fill(0);
		} else {
			for (let f = this.written; f < at; f++) this.data[f % this.capacity] = 0;
		}
		for (let i = from; i < chunk.length; i++)
			this.data[(at + i - from) % this.capacity] = chunk[i] ?? 0;
		this.written = at + chunk.length - from;
	}

	/** Кадры [from, to); `null`, если их нет в кольце. Всегда новый массив. */
	read(from: number, to: number): Float32Array | null {
		if (from >= to || from < this.start || to > this.written) return null;
		const out = new Float32Array(to - from);
		for (let f = from; f < to; f++)
			out[f - from] = this.data[f % this.capacity] ?? 0;
		return out;
	}
}

/** Опорная точка часов offscreen: `ctx.currentTime` и абсолютное время в один момент. */
export interface ClockAnchor {
	ctxS: number;
	epochMs: number;
}

/** Абсолютное время (мс) → номер кадра кольца; `shiftMs > 0` — звук позже видео. */
export function epochToFrame(
	anchor: ClockAnchor,
	epochMs: number,
	sampleRate: number,
	shiftMs: number,
): number {
	return Math.round(
		(anchor.ctxS + (epochMs - anchor.epochMs + shiftMs) / 1000) * sampleRate,
	);
}
