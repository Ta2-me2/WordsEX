import { describe, expect, it } from "vitest";
import {
	downmix,
	fromBase64,
	levels,
	PcmCollector,
	resample,
	toBase64,
	WAV_RATE,
	wavBytes,
} from "../../src/adapters/audio/pcm";

const sine = (hz: number, rate: number, n: number, amp = 1) =>
	Float32Array.from(
		{ length: n },
		(_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate),
	);

describe("downmix", () => {
	it("стерео — среднее каналов", () => {
		const out = downmix([Float32Array.of(1, 0), Float32Array.of(0, 1)]);
		expect([...out]).toEqual([0.5, 0.5]);
	});
	it("моно — копия, а не тот же объект", () => {
		const mono = Float32Array.of(0.1, 0.2);
		const out = downmix([mono]);
		expect(out).not.toBe(mono);
		expect([...out]).toEqual([...mono]);
	});
	it("пусто — длина 0", () => {
		expect(downmix([]).length).toBe(0);
	});
});

describe("PcmCollector", () => {
	const chunk = (from: number) =>
		Float32Array.from({ length: 128 }, (_, i) => from + i);
	it("три куска по 128 заполняют 300 кадров", () => {
		const c = new PcmCollector(300);
		c.push(chunk(0));
		c.push(chunk(128));
		expect(c.full).toBe(false);
		c.push(chunk(256));
		expect(c.full).toBe(true);
		const out = c.take();
		expect(out.length).toBe(300);
		expect(out[299]).toBe(299);
	});
});

describe("levels", () => {
	it("синус 0,5", () => {
		const { peak, rms } = levels(sine(480, 48_000, 4800, 0.5));
		expect(peak).toBeCloseTo(0.5, 2);
		expect(rms).toBeCloseTo(0.3536, 3);
	});
	it("пусто — нули", () => {
		expect(levels(new Float32Array(0))).toEqual({ peak: 0, rms: 0 });
	});
});

describe("resample", () => {
	it("48 000 → 16 000 сохраняет синус", () => {
		const out = resample(sine(440, 48_000, 4800), 48_000, 16_000);
		expect(out.length).toBe(1600);
		for (const i of [0, 10, 500, 1000, 1590])
			expect(out[i]).toBeCloseTo(Math.sin(2 * Math.PI * 440 * (i / 16_000)), 1);
	});
	it("та же частота — копия", () => {
		const pcm = Float32Array.of(1, 2, 3);
		const out = resample(pcm, 8000, 8000);
		expect(out).not.toBe(pcm);
		expect([...out]).toEqual([1, 2, 3]);
	});
});

describe("wavBytes", () => {
	it("заголовок и отсчёты", () => {
		const pcm = new Float32Array(1000);
		pcm[0] = 1.5;
		pcm[1] = -1.5;
		const bytes = wavBytes(pcm, WAV_RATE);
		const view = new DataView(bytes.buffer);
		const tag = (at: number) =>
			String.fromCharCode(...bytes.subarray(at, at + 4));
		expect(bytes.length).toBe(2044);
		expect(tag(0)).toBe("RIFF");
		expect(view.getUint32(4, true)).toBe(36 + 2000);
		expect(tag(8)).toBe("WAVE");
		expect(tag(12)).toBe("fmt ");
		expect(view.getUint32(16, true)).toBe(16);
		expect(view.getUint16(20, true)).toBe(1);
		expect(view.getUint16(22, true)).toBe(1);
		expect(view.getUint32(24, true)).toBe(16_000);
		expect(view.getUint32(28, true)).toBe(32_000);
		expect(view.getUint16(32, true)).toBe(2);
		expect(view.getUint16(34, true)).toBe(16);
		expect(tag(36)).toBe("data");
		expect(view.getUint32(40, true)).toBe(2000);
		expect(view.getInt16(44, true)).toBe(32767);
		expect(view.getInt16(46, true)).toBe(-32768);
		expect(view.getInt16(48, true)).toBe(0);
	});
});

describe("base64", () => {
	it("туда и обратно на 100 000 байт", () => {
		const bytes = new Uint8Array(100_000);
		for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7919) % 256;
		expect(fromBase64(toBase64(bytes))).toEqual(bytes);
	});
	it("пустой массив", () => {
		expect(fromBase64(toBase64(new Uint8Array(0))).length).toBe(0);
	});
});
