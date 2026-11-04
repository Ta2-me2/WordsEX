import { describe, expect, it } from "vitest";
import { epochToFrame, PcmRing } from "../../src/adapters/audio/pcm";

const ramp = (from: number, count: number) =>
	Float32Array.from({ length: count }, (_, i) => from + i);

describe("PcmRing", () => {
	it("пишет и читает в пределах ёмкости", () => {
		const ring = new PcmRing(100);
		ring.write(0, ramp(0, 50));
		expect(ring.end).toBe(50);
		expect(ring.start).toBe(0);
		expect([...(ring.read(10, 14) ?? [])]).toEqual([10, 11, 12, 13]);
	});

	it("после переполнения читаются последние кадры по порядку", () => {
		const ring = new PcmRing(100);
		for (let f = 0; f < 250; f += 50) ring.write(f, ramp(f, 50));
		expect(ring.end).toBe(250);
		expect(ring.start).toBe(150);
		expect([...(ring.read(150, 153) ?? [])]).toEqual([150, 151, 152]);
		expect(ring.read(200, 250)?.[49]).toBe(249);
	});

	it("кадры старше start и за end не отдаёт", () => {
		const ring = new PcmRing(100);
		ring.write(0, ramp(0, 250));
		expect(ring.read(149, 160)).toBeNull();
		expect(ring.read(200, 251)).toBeNull();
		expect(ring.read(200, 200)).toBeNull();
	});

	it("дыра в номерах кадров — тишина", () => {
		const ring = new PcmRing(100);
		ring.write(0, ramp(1, 10));
		ring.write(20, ramp(100, 10));
		expect(ring.end).toBe(30);
		expect([...(ring.read(8, 22) ?? [])]).toEqual([
			9, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 100, 101,
		]);
	});

	it("перекрывающий кусок не дублирует кадры", () => {
		const ring = new PcmRing(100);
		ring.write(0, ramp(0, 10));
		ring.write(5, ramp(5, 10));
		expect(ring.end).toBe(15);
		expect([...(ring.read(0, 15) ?? [])]).toEqual([...ramp(0, 15)]);
		ring.write(3, ramp(3, 4));
		expect(ring.end).toBe(15);
	});

	it("дыра длиннее кольца сбрасывает его", () => {
		const ring = new PcmRing(10);
		ring.write(0, ramp(1, 10));
		ring.write(100, ramp(5, 3));
		expect(ring.end).toBe(103);
		expect([...(ring.read(93, 103) ?? [])]).toEqual([
			0, 0, 0, 0, 0, 0, 0, 5, 6, 7,
		]);
	});
});

describe("epochToFrame", () => {
	const anchor = { ctxS: 10, epochMs: 1_000_000 };
	it("то же время — кадр якоря", () => {
		expect(epochToFrame(anchor, 1_000_000, 48_000, 0)).toBe(480_000);
	});
	it("+500 мс", () => {
		expect(epochToFrame(anchor, 1_000_500, 48_000, 0)).toBe(504_000);
	});
	it("сдвиг звука 100 мс — ещё 4800 кадров", () => {
		expect(epochToFrame(anchor, 1_000_000, 48_000, 100)).toBe(484_800);
	});
	it("сдвиг только у начала: конец клипа остаётся, клип короче на 100 мс", () => {
		const from = epochToFrame(anchor, 1_001_000, 48_000, 100);
		const to = epochToFrame(anchor, 1_003_000, 48_000, 0);
		expect(from).toBe(epochToFrame(anchor, 1_001_000, 48_000, 0) + 4800);
		expect(to).toBe(epochToFrame(anchor, 1_003_000, 48_000, 0));
		expect(to - from).toBe(2 * 48_000 - 4800);
	});
});
