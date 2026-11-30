import { describe, expect, it } from "vitest";
import { buildDeck } from "../../src/core/practice/deck";
import { createPracticeRunner } from "../../src/core/practice/runner";
import { IDLE_MS } from "../../src/core/practice/stopwatch";

// Фразы: 5–7 и 15–17 с; часы идут только по нашему слову.
function setup() {
	let ms = 0;
	let at = 0;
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
	runner.begin(
		buildDeck({
			cues: ["red cats", "blue dogs"].map((text, k) => ({
				id: String(k),
				startMs: 5000 + k * 10_000,
				endMs: 7000 + k * 10_000,
				text,
			})),
			repeats: "play",
			level: "all",
			asr: false,
		}),
	);
	const wait = (by: number) => {
		at += by;
	};
	const frame = (to: number) => {
		ms = to;
		wait(2000);
		runner.frame(to);
	};
	return {
		runner,
		wait,
		frame,
		hear: (k: number) => {
			frame(4800 + k * 10_000);
			frame(7200 + k * 10_000);
		},
		spent: () => {
			runner.send("check");
			const { stage } = runner.game.peek();
			if (stage.kind !== "marked") throw new Error(stage.kind);
			return stage.spentMs;
		},
	};
}

describe("время угадывания", () => {
	it("молча слушали — от паузы до Check", () => {
		const s = setup();
		s.hear(0);
		s.wait(3000);
		s.runner.setBox(0, "red");
		s.wait(1500);
		expect(s.spent()).toBe(4500);
	});
	it("печатали, пока звучит, — от первой буквы", () => {
		const s = setup();
		s.frame(4800);
		s.wait(500);
		s.runner.setBox(0, "r");
		s.wait(1000);
		s.runner.setBox(0, "red");
		s.frame(7200);
		s.wait(400);
		expect(s.spent()).toBe(1000 + 2000 + 400);
	});
	it("подсказка — тоже угадывание", () => {
		const s = setup();
		s.frame(4800);
		s.runner.send("letter");
		s.wait(700);
		expect(s.spent()).toBe(700);
	});
	it("Again, чтобы угадать, счёт не рвёт", () => {
		const s = setup();
		s.hear(0);
		s.wait(1000);
		s.runner.send("again");
		s.wait(2000);
		s.runner.setBox(0, "red");
		s.wait(500);
		expect(s.spent()).toBe(3500);
	});
	it("чтение результата и клип до следующей фразы не в счёт", () => {
		const s = setup();
		s.hear(0);
		s.runner.setBox(0, "red");
		s.wait(100);
		s.spent();
		s.wait(30_000);
		s.runner.send("next");
		s.wait(30_000);
		s.hear(1);
		s.wait(200);
		s.runner.setBox(0, "blue");
		expect(s.spent()).toBe(200);
	});
	it("реклама не в счёт", () => {
		const s = setup();
		s.hear(0);
		s.runner.setBox(0, "red");
		s.wait(1000);
		s.runner.setAd(true);
		s.wait(20_000);
		s.runner.setAd(false);
		s.wait(500);
		expect(s.spent()).toBe(1500);
	});
	it("отошёл — не больше минуты, и кадры простой не обманывают", () => {
		const s = setup();
		s.hear(0);
		s.runner.setBox(0, "red");
		s.wait(20 * 60_000);
		expect(s.spent()).toBe(IDLE_MS);
		const b = setup();
		b.frame(4800);
		b.runner.setBox(0, "red");
		for (let i = 0; i < 100; i++) b.frame(4900);
		expect(b.spent()).toBe(IDLE_MS);
	});
	it("время попадает в ответ и в итоги", () => {
		const s = setup();
		for (const k of [0, 1]) {
			s.hear(k);
			s.wait(1000);
			s.runner.setBox(0, "x");
			s.spent();
			s.runner.send("next");
		}
		const { stage } = s.runner.game.peek();
		expect(stage).toMatchObject({ kind: "finished", summary: { ms: 2000 } });
	});
});
