import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SHOTS } from "../../tools/store-images";

// Картинки карточки Chrome Web Store (этап 31, DECISIONS п. 302): размеры — как требует магазин.
const DIR = "store/images";

/** Ширина и высота PNG из заголовка IHDR. */
function pngSize(path: string) {
	const bytes = readFileSync(path);
	expect(bytes.subarray(1, 4).toString("ascii"), path).toBe("PNG");
	// Магазин: «24-bit PNG (no alpha)» — глубина 8, тип цвета 2 (RGB), не 6 (RGBA).
	expect([bytes[24], bytes[25]], `${path}: не 24-bit RGB`).toEqual([8, 2]);
	return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe("картинки карточки магазина", () => {
	const files = readdirSync(DIR).filter((f) => f.endsWith(".png"));

	it("промо-плитка 440×280", () => {
		expect(pngSize(`${DIR}/promo-440x280.png`)).toEqual({
			width: 440,
			height: 280,
		});
	});

	it("скриншоты — 1280×800, не больше пяти, у каждого есть подпись", () => {
		const shots = files.filter((f) => f.startsWith("screenshot-"));
		expect(shots.length).toBeLessThanOrEqual(5);
		for (const f of shots) {
			expect(pngSize(`${DIR}/${f}`), f).toEqual({ width: 1280, height: 800 });
			expect(SHOTS[Number(f.match(/\d+/)?.[0])]?.caption, f).toBeTruthy();
		}
		expect(files.sort()).toEqual(["promo-440x280.png", ...shots].sort());
	});
});
