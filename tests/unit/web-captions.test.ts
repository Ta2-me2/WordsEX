import { describe, expect, it } from "vitest";
import {
	activeCueTexts,
	HINT_AFTER_MISSES,
	hintDue,
	isCaptionText,
	normalizeCaption,
	stableClasses,
} from "../../src/adapters/platforms/web/captions";
import type { Cue } from "../../src/core/cues";

const cue = (
	id: string,
	startMs: number,
	endMs: number,
	text: string,
): Cue => ({
	id,
	startMs,
	endMs,
	text,
});

describe("normalizeCaption", () => {
	it("убирает теги, тире диалога, пунктуацию и регистр", () => {
		expect(normalizeCaption("<i>- Hello, there!</i>\n- What?")).toBe(
			"hello there what",
		);
	});

	it("кириллица остаётся, пробелы сжаты", () => {
		expect(normalizeCaption("  Это   был\nдолгий день.  ")).toBe(
			"это был долгий день",
		);
	});
});

describe("activeCueTexts", () => {
	const en = [cue("1", 1000, 3000, "First line."), cue("2", 5000, 7000, "")];
	const ru = [cue("1", 1400, 3400, "Первая строка.")];

	it("реплики всех дорожек в этот момент", () => {
		expect(activeCueTexts([en, ru], 2000)).toEqual([
			"first line",
			"первая строка",
		]);
	});

	it("запас ±250 мс по краям", () => {
		expect(activeCueTexts([en], 750)).toEqual(["first line"]);
		expect(activeCueTexts([en], 3250)).toEqual(["first line"]);
		expect(activeCueTexts([en], 749)).toEqual([]);
		expect(activeCueTexts([en], 3251)).toEqual([]);
	});

	it("пустые реплики выкидываются", () => {
		expect(activeCueTexts([en], 6000)).toEqual([]);
	});
});

describe("isCaptionText", () => {
	const active = ["what are you doing here with them"];

	it("строка двухстрочной реплики — субтитры плеера", () => {
		expect(isCaptionText("what are you doing", active)).toBe(true);
	});

	it("элемент с репликой и лишним текстом — тоже", () => {
		expect(
			isCaptionText("what are you doing here with them 0012", active),
		).toBe(true);
	});

	it("короче трёх букв — нет", () => {
		expect(isCaptionText("wh", active)).toBe(false);
	});

	it("чужой текст — нет", () => {
		expect(isCaptionText("подбор рекламы", active)).toBe(false);
	});
});

describe("stableClasses", () => {
	it("классы состояния отброшены, части слов — нет", () => {
		expect(
			stableClasses(["subs", "active", "is-visible", "vjs-hidden"]),
		).toEqual(["subs", "vjs-hidden"]);
	});

	it("хеши с четырьмя цифрами подряд отброшены", () => {
		expect(stableClasses(["x8f3a9100", "caption"])).toEqual(["caption"]);
	});

	it("не больше трёх", () => {
		expect(stableClasses(["a", "b", "c", "d", "e"])).toEqual(["a", "b", "c"]);
	});
});

describe("hintDue", () => {
	const due = {
		ruleCss: false,
		tracksHidden: 0,
		found: 0,
		misses: HINT_AFTER_MISSES,
		hinted: false,
	};

	it("ничего не спрятано и промахов достаточно — пора", () => {
		expect(hintDue(due)).toBe(true);
	});

	it("уже подсказали — нет", () => {
		expect(hintDue({ ...due, hinted: true })).toBe(false);
	});

	it("у плеера есть CSS — нет", () => {
		expect(hintDue({ ...due, ruleCss: true })).toBe(false);
	});

	it("дорожки плеера спрятаны — нет", () => {
		expect(hintDue({ ...due, tracksHidden: 1 })).toBe(false);
	});

	it("элемент реплики найден — нет", () => {
		expect(hintDue({ ...due, found: 1 })).toBe(false);
	});

	it("промахов мало — нет", () => {
		expect(hintDue({ ...due, misses: HINT_AFTER_MISSES - 1 })).toBe(false);
	});
});
