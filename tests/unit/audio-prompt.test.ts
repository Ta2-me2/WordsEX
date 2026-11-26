import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	estimateLeftMs,
	STEP_OVERHEAD_MS,
	stepPlanMs,
} from "../../src/adapters/audio/collect";
import {
	type AudioPromptDeps,
	createAudioPrompt,
	episodeEnded,
	leftText,
} from "../../src/core/audio-prompt";
import type { Cue } from "../../src/core/cues";
import { uiLang } from "../../src/core/i18n";

const cue = (id: string, startMs: number, endMs: number): Cue => ({
	id,
	startMs,
	endMs,
	text: id,
});
const CUES = [cue("a", 1000, 2000), cue("b", 600_000, 602_000)];

describe("конец серии", () => {
	it("за 30 с до конца видео; у коротких — последние 10 %", () => {
		expect(episodeEnded(1_469_000, 1_500_000)).toBe(false);
		expect(episodeEnded(1_470_000, 1_500_000)).toBe(true);
		expect(episodeEnded(85_000, 100_000)).toBe(false);
		expect(episodeEnded(90_000, 100_000)).toBe(true);
		expect(episodeEnded(0, undefined)).toBe(false);
	});

	it("сайт показал свои кнопки конца (Netflix) — сразу", () => {
		expect(episodeEnded(10_000, 1_500_000, true)).toBe(true);
	});
});

describe("подсказка о записи", () => {
	let videoKey = "youtube:v";
	let deps: AudioPromptDeps;
	let pending = 3;
	let record: { ok: boolean; error?: string } = { ok: true };
	beforeEach(() => {
		vi.useFakeTimers();
		videoKey = "youtube:v";
		pending = 3;
		record = { ok: true };
		deps = {
			enabled: () => true,
			active: () => true,
			context: () => ({ videoKey, cues: CUES }),
			durationMs: () => 1_500_000,
			pending: async () => pending,
			record: async () => record,
			noRight: (e) => e.includes("activeTab"),
			shortcut: async () => "⌥⇧A",
		};
	});
	afterEach(() => vi.useRealTimers());

	const tickAt = async (
		prompt: ReturnType<typeof createAudioPrompt>,
		ms: number,
	) => {
		vi.advanceTimersByTime(1500);
		prompt.tick(ms);
		await vi.runAllTimersAsync();
	};

	it("в конце — вопрос с числом фраз, один раз на видео", async () => {
		const prompt = createAudioPrompt(deps);
		await tickAt(prompt, 100_000);
		expect(prompt.view.value).toBeNull();
		await tickAt(prompt, 1_480_000);
		expect(prompt.view.value).toEqual({ kind: "ask", phrases: 3 });
		prompt.dismiss();
		await tickAt(prompt, 1_490_000);
		expect(prompt.view.value).toBeNull();
	});

	it("нечего записывать, выключено в настройках, реклама — не спрашиваем", async () => {
		pending = 0;
		const empty = createAudioPrompt(deps);
		await tickAt(empty, 1_480_000);
		expect(empty.view.value).toBeNull();
		pending = 3;
		const off = createAudioPrompt({ ...deps, enabled: () => false });
		await tickAt(off, 1_480_000);
		expect(off.view.value).toBeNull();
		const ad = createAudioPrompt({ ...deps, active: () => false });
		await tickAt(ad, 1_480_000);
		expect(ad.view.value).toBeNull();
	});

	it("нет права на запись — показать клавишу", async () => {
		record = { ok: false, error: "Extension has not been invoked (activeTab)" };
		const prompt = createAudioPrompt(deps);
		await tickAt(prompt, 1_480_000);
		await prompt.record();
		expect(prompt.view.value).toEqual({
			kind: "shortcut",
			phrases: 3,
			shortcut: "⌥⇧A",
		});
	});

	it("ход записи и итог; итог прячется сам", async () => {
		const prompt = createAudioPrompt(deps);
		prompt.progress({ done: 1, failed: 0, total: 3, finished: false });
		expect(prompt.view.value).toEqual({
			kind: "recording",
			done: 1,
			failed: 0,
			total: 3,
		});
		prompt.progress({
			done: 1,
			failed: 1,
			total: 3,
			finished: false,
			leftMs: 12_000,
		});
		expect(prompt.view.value).toEqual({
			kind: "recording",
			done: 1,
			failed: 1,
			total: 3,
			leftMs: 12_000,
		});
		prompt.progress({ done: 3, failed: 0, total: 3, finished: true });
		expect(prompt.view.value).toEqual({ kind: "done", total: 3, failed: 0 });
		vi.advanceTimersByTime(6000);
		expect(prompt.view.value).toBeNull();
	});

	it("клавиша: ошибка или «нечего записывать» — видно на странице", async () => {
		const prompt = createAudioPrompt(deps);
		prompt.result({ ok: true, done: 0, failed: 0 });
		expect(prompt.view.value).toEqual({ kind: "nothing" });
		prompt.result({ ok: false, error: "no video" });
		expect(prompt.view.value).toEqual({ kind: "error", error: "no video" });
		// Сбор шёл на странице — его итог не перебиваем.
		prompt.progress({ done: 2, failed: 0, total: 2, finished: true });
		prompt.result({ ok: true, done: 2, failed: 0 });
		expect(prompt.view.value?.kind).toBe("done");
	});

	it("клавиша без права на запись (Dia) — вопрос с «Record», а не ошибка Chrome", async () => {
		const prompt = createAudioPrompt(deps);
		const noRight = "Error: Extension has not been invoked (see activeTab)";
		await prompt.result({ ok: false, error: noRight });
		expect(prompt.view.value).toEqual({ kind: "ask", phrases: 3 });
		pending = 0;
		const fresh = createAudioPrompt(deps);
		await fresh.result({ ok: false, error: noRight });
		expect(fresh.view.value).toEqual({ kind: "nothing" });
	});

	it("автопереход: вопрос про прежнюю серию убираем", async () => {
		const prompt = createAudioPrompt(deps);
		await tickAt(prompt, 1_480_000);
		expect(prompt.view.value?.kind).toBe("ask");
		videoKey = "netflix:2";
		await tickAt(prompt, 10_000);
		expect(prompt.view.value).toBeNull();
	});
});

describe("сколько осталось записывать", () => {
	it("план шага — проигрывание от перемотки до конца плюс накладные", () => {
		expect(stepPlanMs({ seekMs: 1000, untilMs: 4000 })).toBe(
			3000 + STEP_OVERHEAD_MS,
		);
	});

	it("до первого шага — по плану; дальше — с поправкой на настоящий темп", () => {
		const plans = [2000, 2000, 4000];
		expect(estimateLeftMs(plans, 0, 0)).toBe(8000);
		// Первый шаг шёл вдвое дольше плана — остальные тоже.
		expect(estimateLeftMs(plans, 1, 4000)).toBe(12_000);
		expect(estimateLeftMs(plans, 3, 9000)).toBe(0);
	});

	it("текст: секунды по 5, минуты, «почти всё»", () => {
		uiLang.value = "en";
		expect(leftText(2000)).toBe("almost done");
		expect(leftText(23_000)).toBe("about 25 s left");
		expect(leftText(150_000)).toBe("about 3 min left");
		uiLang.value = "ru";
		expect(leftText(23_000)).toBe("осталось ~25 с");
		uiLang.value = "en";
	});
});
