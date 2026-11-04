import { describe, expect, it } from "vitest";
import { clipsFromWire, clipsToWire } from "../../src/db/messages";

describe("клипы в сообщениях", () => {
	it("туда и обратно — байты те же, секунды сохраняются", () => {
		const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => i % 256);
		const clips = {
			a: { bytes, ext: "m4a" as const, seconds: 2.5 },
			b: { bytes: Uint8Array.of(0, 255, 7), ext: "wav" as const },
		};
		const wire = clipsToWire(clips);
		expect(typeof wire.a?.data).toBe("string");
		expect(JSON.parse(JSON.stringify(wire))).toEqual(wire);
		const back = clipsFromWire(wire);
		expect(back.a?.bytes).toEqual(bytes);
		expect(back.a?.seconds).toBe(2.5);
		expect(back.b?.bytes).toEqual(Uint8Array.of(0, 255, 7));
		expect(back.b?.ext).toBe("wav");
		expect(back.b).not.toHaveProperty("seconds");
	});

	it("пусто — пусто", () => {
		expect(clipsFromWire(clipsToWire({}))).toEqual({});
	});
});
