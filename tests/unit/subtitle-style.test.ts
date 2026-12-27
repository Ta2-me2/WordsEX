import { afterEach, describe, expect, it, vi } from "vitest";
import {
	clampBox,
	DEFAULT_STYLE,
	diskToSv,
	hexToHsv,
	hsvToHex,
	idiomColor,
	loadSubtitleStyle,
	parseStyle,
	SUBTITLE_STYLE_KEY,
	svToDisk,
	withoutLayout,
} from "../../src/core/subtitle-style";

afterEach(() => {
	vi.useRealTimers();
});

describe("стиль субтитров", () => {
	it("пусто и мусор — по умолчанию, по полям", () => {
		expect(parseStyle(undefined)).toEqual(DEFAULT_STYLE);
		expect(
			parseStyle({
				cue: { size: 999, font: "comic", color: "red" },
				ru: { size: 30.4, font: "serif", color: "#AABBCC" },
				plate: "neon",
				place: { x: 2, y: -1 },
			}),
		).toEqual({
			cue: { size: 64, font: "system", color: "#ffffff" },
			ru: { size: 30, font: "serif", color: "#aabbcc" },
			plate: "dim",
			place: { x: 1, y: 0 },
		});
		expect(parseStyle({ plate: "black" }).plate).toBe("black");
		expect(parseStyle({ place: { x: 0.5 } }).place).toBeUndefined();
	});

	it("шрифт «Netflix» (этап 33) читается у реплики и перевода, цвета — прежние", () => {
		const saved = {
			...DEFAULT_STYLE,
			cue: { ...DEFAULT_STYLE.cue, font: "netflix" },
			ru: { ...DEFAULT_STYLE.ru, font: "netflix" },
		};
		expect(parseStyle(saved)).toEqual(saved);
		expect(parseStyle(saved).ru.color).toBe("#ffe9a8");
	});

	it("HSV ↔ hex", () => {
		expect(hsvToHex({ h: 0, s: 0, v: 1 })).toBe("#ffffff");
		expect(hsvToHex({ h: 0, s: 1, v: 1 })).toBe("#ff0000");
		expect(hsvToHex({ h: 120, s: 1, v: 1 })).toBe("#00ff00");
		expect(hsvToHex({ h: 240, s: 0.5, v: 1 })).toBe("#8080ff");
		for (const hex of ["#ffe9a8", "#39ff8a", "#123456", "#ffffff"])
			expect(hsvToHex(hexToHsv(hex))).toBe(hex);
	});

	it("цвет выражения (этап 34) — золото; у жёлтых субтитров — оранжевый, иначе сольётся", () => {
		for (const cue of [
			"#ffffff",
			"#cccccc",
			"#000000",
			"#ffe9a8",
			"#ff8a1f",
			"#39ff8a",
			"#4f7cff",
		])
			expect(idiomColor(cue), cue).toBe("#ffc83d");
		for (const cue of [
			"#ffff00",
			"#ffe45c",
			"#ffd84d",
			"#f5c518",
			"#ffc83d",
			"#ffb300",
		])
			expect(idiomColor(cue), cue).toBe("#ff8a1f");
	});

	it("правка — сразу на вкладке, в хранилище — одной записью после паузы", async () => {
		vi.useFakeTimers();
		const set = vi.fn(async () => {});
		const look = loadSubtitleStyle({ get: async () => undefined, set });
		await vi.runAllTimersAsync();
		for (const x of [0.1, 0.2, 0.3])
			look.set({ ...DEFAULT_STYLE, place: { x, y: 0.5 } });
		expect(look.style.value.place).toEqual({ x: 0.3, y: 0.5 });
		expect(set).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(400);
		expect(set).toHaveBeenCalledTimes(1);
		expect(set).toHaveBeenCalledWith(SUBTITLE_STYLE_KEY, {
			...DEFAULT_STYLE,
			place: { x: 0.3, y: 0.5 },
		});
	});
});

describe("круг насыщенности и яркости", () => {
	const d = Math.SQRT1_2 * 0.99;
	it("края под 45°: белый слева вверху, полный цвет справа вверху, чёрный внизу", () => {
		expect(diskToSv(-d, -d)).toEqual({ s: 0, v: 1 });
		expect(diskToSv(d, -d)).toEqual({ s: 1, v: 1 });
		expect(diskToSv(0, 0.99).v).toBe(0);
		expect(diskToSv(0, 0)).toEqual({ s: 0.5, v: 0.5 });
		// За краем круга — точка на краю.
		expect(diskToSv(5, -5)).toEqual({ s: 1, v: 1 });
	});

	it("туда и обратно — то же место", () => {
		for (const [s, v] of [
			[0.3, 0.6],
			[0.8, 0.2],
			[0.5, 0.5],
			[0.1, 0.9],
		] as const) {
			const { x, y } = svToDisk(s, v);
			const back = diskToSv(x, y);
			expect(back.s).toBeCloseTo(s, 5);
			expect(back.v).toBeCloseTo(v, 5);
		}
	});
});

describe("размер плашки", () => {
	it("ширина 20–100 %, высота 0–60 %; пустая высота — по тексту", () => {
		expect(clampBox({ w: 1.5, h: 0.9 })).toEqual({ w: 1, h: 0.6 });
		expect(clampBox({ w: 0.05 })).toEqual({ w: 0.2 });
		expect(clampBox({ h: 0 })).toBeUndefined();
		expect(parseStyle({ box: { w: 0.9, h: "x" } }).box).toEqual({ w: 0.9 });
		expect(parseStyle({ box: {} }).box).toBeUndefined();
	});

	it("двойной клик и «Вернуть на место» сбрасывают и место, и размер", () => {
		expect(
			withoutLayout({
				...DEFAULT_STYLE,
				place: { x: 0.2, y: 0.3 },
				box: { w: 0.9 },
			}),
		).toEqual(DEFAULT_STYLE);
	});
});
