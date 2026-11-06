import { describe, expect, it } from "vitest";
import { nextShown } from "../../src/core/overlay/smooth";

describe("nextShown: плавный текст ответа", () => {
	it("догоняет быстро, но не разом: 100 знаков — 4…18 кадров", () => {
		let shown = 0;
		let frames = 0;
		while (shown < 100) {
			shown = nextShown(shown, 100, 16);
			frames++;
		}
		expect(frames).toBeLessThanOrEqual(18);
		expect(frames).toBeGreaterThan(3);
	});

	it("не медленнее 300 знаков в секунду и хотя бы знак за кадр", () => {
		expect(nextShown(0, 2, 16)).toBe(2);
		expect(nextShown(990, 1000, 16)).toBe(995);
	});

	it("показано всё — стоит", () => {
		expect(nextShown(10, 10, 16)).toBe(10);
		expect(nextShown(12, 10, 16)).toBe(10);
	});
});
