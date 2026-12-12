import { describe, expect, it, vi } from "vitest";
import {
	createPracticeSettings,
	DEFAULT_PRACTICE,
	isLyricTitle,
	PRACTICE_KEY,
	parsePractice,
} from "../../src/core/practice/settings";

const tick = () => new Promise((done) => setTimeout(done));

describe("parsePractice", () => {
	it("мусор — по умолчанию", () => {
		for (const v of [undefined, null, 5, "x", [], { level: 1, hint: "no" }])
			expect(parsePractice(v)).toEqual(DEFAULT_PRACTICE);
	});
	it("годные поля остаются", () => {
		expect(parsePractice({ level: "few", repeats: "x" })).toEqual({
			...DEFAULT_PRACTICE,
			level: "few",
		});
	});
	it("высота — от 0,1 до 1", () => {
		const of = (blurHeight: unknown) =>
			parsePractice({ blurHeight }).blurHeight;
		expect([of(0), of(5), of(Number.NaN), of(0.5)]).toEqual([
			0.1, 1, 0.35, 0.5,
		]);
	});
});

describe("createPracticeSettings", () => {
	it("чтение, правка, запись, перечитывание", async () => {
		let saved: unknown = { level: "half" };
		let changed = () => {};
		const set = vi.fn(async (_key: string, v: unknown) => {
			saved = v;
		});
		const s = createPracticeSettings({ get: async () => saved, set }, (cb) => {
			changed = cb;
		});
		expect(s.value.value).toEqual(DEFAULT_PRACTICE);
		await tick();
		expect(s.value.value.level).toBe("half");
		s.set({ hint: "none" });
		expect(set).toHaveBeenCalledWith(PRACTICE_KEY, {
			...DEFAULT_PRACTICE,
			level: "half",
			hint: "none",
		});
		saved = { level: "few" };
		changed();
		await tick();
		expect(s.value.value.level).toBe("few");
	});
	it("чтение, начатое до правки, её не затирает", async () => {
		let give: (v: unknown) => void = () => {};
		const s = createPracticeSettings({
			get: () =>
				new Promise((done) => {
					give = done;
				}),
			set: async () => {},
		});
		s.set({ level: "few" });
		give({ level: "half" });
		await tick();
		expect(s.value.value.level).toBe("few");
	});
	it("хранилище сломано или его нет — работает", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const fail = () => Promise.reject(new Error("нет"));
		for (const store of [null, { get: fail, set: fail }]) {
			const s = createPracticeSettings(store);
			s.set({ repeats: "type" });
			await tick();
			expect(s.value.value.repeats).toBe("type");
		}
		expect(warn).toHaveBeenCalledTimes(1);
		warn.mockRestore();
	});
});

it("название лирик-видео", () => {
	for (const s of ["Song (Lyric Video)", "KARAOKE", "lyrics"])
		expect(isLyricTitle(s)).toBe(true);
	for (const s of ["Lyrical", ""]) expect(isLyricTitle(s)).toBe(false);
});

it("название лирик-видео на других языках (Я8a)", () => {
	for (const s of [
		"Rammstein – Sonne (Songtext)",
		"Shakira - Hips Don't Lie (Letra)",
		"Stromae - Papaoutai (Paroles)",
		"Måneskin - Zitti e buoni (testo)",
		"Би-2 — Полковнику никто не пишет (текст песни)",
		"Tarkan - Şımarık (Şarkı Sözleri)",
		"Karaoké Édith Piaf",
	])
		expect(isLyricTitle(s)).toBe(true);
	for (const s of [
		"Testosterone explained",
		"Der Text des Gesetzes",
		"Pelirika",
		"Lirikal",
	])
		expect(isLyricTitle(s), s).toBe(false);
});
