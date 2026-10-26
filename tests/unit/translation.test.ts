import { describe, expect, it } from "vitest";
import { CHROME_INFO } from "../../src/adapters/translators/chrome";
import type { Cue } from "../../src/core/cues";
import {
	batchesOf,
	type Display,
	headOf,
	missingCues,
	type PackKind,
	type TranslationRecord,
	type TranslationView,
	translationKey,
	translationView,
} from "../../src/core/translation";

const cue = (id: string): Cue => ({ id, startMs: 0, endMs: 1, text: id });

describe("translationKey", () => {
	it("trackKey:provider:model:promptVersion (F4)", () => {
		expect(translationKey("youtube:abc:en.human", CHROME_INFO)).toBe(
			"youtube:abc:en.human:chrome:en-ru:1",
		);
	});

	it("headOf раскладывает ключ по полям", () => {
		expect(headOf("netflix:1:en.cc", CHROME_INFO)).toEqual({
			key: "netflix:1:en.cc:chrome:en-ru:1",
			trackKey: "netflix:1:en.cc",
			provider: "chrome",
			model: "en-ru",
			promptVersion: 1,
		});
	});
});

describe("missingCues", () => {
	const cues = ["0", "1", "2"].map(cue);

	it("нет записи — переводить все", () => {
		expect(missingCues(cues, null)).toEqual(cues);
	});

	it("переведённые выпадают", () => {
		const record: TranslationRecord = {
			...headOf("t", CHROME_INFO),
			byCue: { "1": { ru: "раз", idioms: [] } },
			batches: [],
		};
		expect(missingCues(cues, record).map((c) => c.id)).toEqual(["0", "2"]);
	});
});

describe("batchesOf", () => {
	it("по 50, последняя неполная", () => {
		const items = Array.from({ length: 120 }, (_, i) => i);
		expect(batchesOf(items).map((b) => b.length)).toEqual([50, 50, 20]);
		expect(batchesOf(items)[1]?.[0]).toBe(50);
	});

	it("ровно на границе — без пустой пачки", () => {
		expect(batchesOf([1, 2, 3, 4], 2)).toEqual([
			[1, 2],
			[3, 4],
		]);
	});

	it("пусто — нет пачек", () => {
		expect(batchesOf([])).toEqual([]);
	});
});

describe("translationView", () => {
	type Row = [
		string,
		"hear" | "always",
		Display,
		boolean,
		string | undefined,
		PackKind,
		TranslationView | null,
	];
	const ru = "Привет.";
	const rows: Row[] = [
		// «На слух»: только по ↑, способ не важен.
		["слух, без ↑", "hear", "open", false, ru, "ready", null],
		[
			"слух, ↑",
			"hear",
			"hidden",
			true,
			ru,
			"ready",
			{ text: ru, look: "open" },
		],
		[
			"слух, ↑, размыт",
			"hear",
			"blur",
			true,
			ru,
			"ready",
			{ text: ru, look: "open" },
		],
		// «Всегда»: по способу.
		[
			"всегда, открыт",
			"always",
			"open",
			false,
			ru,
			"ready",
			{ text: ru, look: "open" },
		],
		[
			"всегда, размыт",
			"always",
			"blur",
			false,
			ru,
			"ready",
			{ text: ru, look: "blur" },
		],
		[
			"всегда, размыт, ↑",
			"always",
			"blur",
			true,
			ru,
			"ready",
			{ text: ru, look: "open" },
		],
		["всегда, скрыт", "always", "hidden", false, ru, "ready", null],
		[
			"всегда, скрыт, ↑",
			"always",
			"hidden",
			true,
			ru,
			"ready",
			{ text: ru, look: "open" },
		],
		// Перевода нет: пояснение — только по ↑.
		["нет перевода, без ↑", "always", "open", false, undefined, "ready", null],
		[
			"готовится",
			"hear",
			"blur",
			true,
			undefined,
			"ready",
			{ text: "перевод готовится…", look: "note" },
		],
		[
			"пакет качается",
			"always",
			"open",
			true,
			undefined,
			"downloading",
			{ text: "перевод готовится…", look: "note" },
		],
		[
			"нужен пакет",
			"hear",
			"blur",
			true,
			undefined,
			"needs-download",
			{ text: "нажмите кнопку Words EX, чтобы скачать перевод", look: "note" },
		],
		[
			"недоступен",
			"hear",
			"blur",
			true,
			undefined,
			"unavailable",
			{ text: "перевод недоступен в этом браузере", look: "note" },
		],
	];
	it.each(rows)("%s", (_name, mode, display, reveal, text, pack, expected) => {
		expect(translationView({ mode, display, reveal, ru: text, pack })).toEqual(
			expected,
		);
	});
});
