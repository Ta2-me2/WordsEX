import { afterEach, describe, expect, it, vi } from "vitest";
import type { Cue } from "../../src/core/cues";
import type { LangCode } from "../../src/core/languages";
import { buildDeck } from "../../src/core/practice/deck";
import { createPracticeRunner } from "../../src/core/practice/runner";
import {
	keepTime,
	localDay,
	type PracticeTime,
	SEND_AFTER_MS,
} from "../../src/core/practice/time";

// Время игры для Words (М10): сумма `answer.ms` на «Next», по местному дню и «Meanings in».

const cues: Cue[] = ["red cats", "blue dogs", "green birds"].map((text, k) => ({
	id: String(k),
	startMs: 5000 + k * 10_000,
	endMs: 7000 + k * 10_000,
	text,
}));
const deck = buildDeck({ cues, repeats: "play", level: "all", asr: true });

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function setup(
	add?: (time: PracticeTime) => Promise<void>,
	learning?: () => LangCode,
) {
	vi.useFakeTimers();
	let ms = 0;
	let at = 0;
	let clock = new Date(2026, 11, 2, 23, 59).getTime();
	let native: LangCode = "ru";
	const runner = createPracticeRunner({
		player: {
			currentMs: () => ms,
			paused: () => false,
			seek: (to) => {
				ms = to;
			},
			play: () => {},
			pause: () => {},
		},
		slow: () => {},
		focus: () => {},
		now: () => at,
	});
	const added: PracticeTime[] = [];
	const send = vi.fn();
	const time = keepTime({
		runner,
		add: async (one) => {
			added.push(one);
			await add?.(one);
		},
		native: () => native,
		...(learning && { learning }),
		send,
		now: () => clock,
	});
	runner.begin(deck);
	/** Дослушать фразу `k` и угадывать её `spent` мс. */
	const play = (k: number, text: string, spent: number) => {
		// Кадр цели перемотки ждём не дольше секунды.
		at += 2000;
		ms = 4800 + k * 10_000;
		runner.frame(ms);
		at += 2000;
		ms = 7200 + k * 10_000;
		runner.frame(ms);
		runner.fill(0, text.split(" "));
		at += spent;
		runner.send("check");
	};
	return {
		runner,
		added,
		send,
		time,
		play,
		next: () => runner.send("next"),
		pass: (by: number) => {
			at += by;
		},
		setClock: (to: number) => {
			clock = to;
		},
		setNative: (to: LangCode) => {
			native = to;
		},
	};
}

describe("localDay", () => {
	it("местный день, а не UTC", () => {
		expect(localDay(new Date(2026, 0, 5, 0, 1).getTime())).toBe("2026-01-05");
		expect(localDay(new Date(2026, 11, 31, 23, 59).getTime())).toBe(
			"2026-12-31",
		);
	});
});

describe("keepTime", () => {
	it("язык клипа (Я7a): немецкая дорожка — de → ru; сменилась на английскую — en", () => {
		let lang: LangCode = "de";
		const s = setup(undefined, () => lang);
		s.play(0, "red cats", 2000);
		s.next();
		lang = "en";
		s.play(1, "red dogs", 3000);
		s.next();
		expect(s.added).toEqual([
			{ learningCode: "de", nativeCode: "ru", day: "2026-12-02", ms: 2000 },
			{ learningCode: "en", nativeCode: "ru", day: "2026-12-02", ms: 3000 },
		]);
	});

	it("на «Next», а не на «Check»; чтение результата не в счёт", () => {
		const s = setup();
		s.play(0, "red cats", 4000);
		expect(s.added).toEqual([]);
		s.pass(30_000);
		s.next();
		expect(s.added).toEqual([
			{ learningCode: "en", nativeCode: "ru", day: "2026-12-02", ms: 4000 },
		]);
	});

	it("«I was right» туда и обратно — ответ один, время то же", () => {
		const s = setup();
		s.play(0, "red dogs", 3000);
		s.runner.send("iWasRight");
		s.runner.send("iWasRight");
		s.runner.send("iWasRight");
		s.next();
		expect(s.added.map((t) => t.ms)).toEqual([3000]);
	});

	it("полночь посреди строки: день — когда ответ записан; язык — «Meanings in» тогда же", () => {
		const s = setup();
		s.play(0, "red cats", 2000);
		s.setClock(new Date(2026, 11, 3, 0, 0, 30).getTime());
		s.setNative("en");
		s.next();
		expect(s.added).toEqual([
			{ learningCode: "en", nativeCode: "en", day: "2026-12-03", ms: 2000 },
		]);
	});

	it("второй круг и повторы считаются", () => {
		const s = setup();
		s.play(0, "red dogs", 1000);
		s.next();
		s.play(1, "blue dogs", 1000);
		s.next();
		s.play(2, "green birds", 1000);
		s.next();
		expect(s.runner.game.value.stage.kind).toBe("finished");
		s.runner.send("practiceMissed");
		s.play(0, "red cats", 5000);
		s.next();
		expect(s.added.map((t) => t.ms)).toEqual([1000, 1000, 1000, 5000]);
	});

	it("убранная строка и ответ без времени — ничего", () => {
		const s = setup();
		s.play(0, "red dogs", 0);
		s.next();
		s.play(1, "blue dogs", 2000);
		s.runner.send("muteLine");
		expect(s.added).toEqual([]);
	});

	it("фон будит минута с лишним после последнего ответа, а не каждый ответ", async () => {
		const s = setup();
		s.play(0, "red cats", 1000);
		s.next();
		vi.advanceTimersByTime(SEND_AFTER_MS - 1000);
		s.play(1, "blue dogs", 1000);
		s.next();
		vi.advanceTimersByTime(SEND_AFTER_MS - 1);
		expect(s.send).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(s.send).toHaveBeenCalledTimes(1);
		expect(SEND_AFTER_MS).toBeGreaterThan(60_000);
	});

	it("выход из игры — сразу, после записи; без новых ответов — нет", async () => {
		let done = () => {};
		const s = setup(() => new Promise<void>((r) => (done = r)));
		s.time.destroy();
		s.play(0, "red cats", 1000);
		s.next();
		s.time.destroy();
		await Promise.resolve();
		expect(s.send).not.toHaveBeenCalled();
		done();
		await vi.waitFor(() => expect(s.send).toHaveBeenCalledTimes(1));
		s.time.destroy();
		await Promise.resolve();
		expect(s.send).toHaveBeenCalledTimes(1);
	});

	it("сбой записи игру не ломает", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const s = setup(async () => {
			throw new Error("фон спит");
		});
		s.play(0, "red cats", 1000);
		s.next();
		await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
		expect(s.runner.game.value.stage.kind).toBe("lead");
	});
});
