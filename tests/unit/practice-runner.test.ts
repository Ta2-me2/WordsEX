import { describe, expect, it } from "vitest";
import type { Cue } from "../../src/core/cues";
import { buildDeck } from "../../src/core/practice/deck";
import { createPracticeRunner } from "../../src/core/practice/runner";

// Окна фраз: 4700–7200 и 14700–17200.
const cues: Cue[] = ["red cats", "blue dogs"].map((text, k) => ({
	id: String(k),
	startMs: 5000 + k * 10_000,
	endMs: 7000 + k * 10_000,
	text,
}));
const deckOf = (texts = cues) =>
	buildDeck({ cues: texts, repeats: "play", level: "all", asr: true });

function setup() {
	let ms = 0;
	let at = 0;
	let paused = true;
	const log: string[] = [];
	const runner = createPracticeRunner({
		player: {
			currentMs: () => ms,
			paused: () => paused,
			seek: (to) => {
				ms = to;
				log.push(`seek ${to}`);
			},
			play: () => {
				paused = false;
				log.push("play");
			},
			pause: () => {
				paused = true;
				log.push("pause");
			},
		},
		slow: (on) => log.push(`slow ${on}`),
		focus: (box) => log.push(`focus ${box}`),
		now: () => at,
	});
	const frame = (to: number) => {
		ms = to;
		at += 2000;
		runner.frame(to);
	};
	return {
		runner,
		frame,
		kind: () => runner.game.value.stage.kind,
		take: () => log.splice(0),
		run: () => {
			paused = false;
		},
		hear: (k: number) => {
			frame(4800 + k * 10_000);
			frame(7200 + k * 10_000);
		},
		say: (text: string) => {
			runner.fill(0, text.split(" "));
			runner.send("check");
			runner.send("next");
		},
	};
}

describe("createPracticeRunner", () => {
	it("от «Start» до итогов: порядок команд плееру", () => {
		const s = setup();
		s.runner.begin(deckOf());
		expect(s.take()).toEqual(["seek 0", "play"]);
		s.hear(0);
		expect(s.take()).toEqual(["pause"]);
		s.say("red cats");
		expect(s.take()).toEqual(["focus 1", "play"]);
		expect(s.kind()).toBe("lead");
		s.hear(1);
		s.say("blue dogs");
		expect(s.kind()).toBe("finished");
		expect(s.take()).toEqual(["pause", "focus 1", "pause"]);
	});

	it("медленнее — своя скорость, в конце прежняя", () => {
		const s = setup();
		s.runner.begin(deckOf());
		s.hear(0);
		s.take();
		s.runner.send("slower");
		expect(s.take()).toEqual(["slow true", "seek 4700", "play"]);
		s.hear(0);
		expect(s.take()).toEqual(["pause", "slow false"]);
	});

	it("страховка: где должно стоять — стоит, где играет — не мешает", () => {
		const s = setup();
		const pushed = () => {
			s.run();
			s.take();
			s.frame(7300);
			return s.take();
		};
		expect(pushed()).toEqual(["pause"]);
		s.runner.begin(deckOf());
		s.frame(100);
		s.frame(4800);
		expect(s.kind()).toBe("phrase");
		expect(s.take()).not.toContain("pause");
		s.frame(7200);
		expect(pushed()).toEqual(["pause"]);
		s.runner.fill(0, ["red"]);
		s.runner.send("check");
		expect(s.kind()).toBe("marked");
		expect(pushed()).toEqual(["pause"]);
		s.runner.setAd(true);
		expect(pushed()).toEqual([]);
		s.runner.setAd(false);
		s.runner.send("next");
		s.hear(1);
		s.say("blue dogs");
		expect(s.kind()).toBe("finished");
		expect(pushed()).toEqual(["pause"]);
	});

	it("реклама посреди фразы: плеер не трогаем, потом фраза сначала", () => {
		const s = setup();
		s.runner.begin(deckOf());
		s.frame(100);
		s.frame(4800);
		s.runner.setBox(0, "re");
		s.take();
		s.runner.setAd(true);
		s.runner.setAd(true);
		s.frame(15_000);
		s.runner.send("again");
		expect(s.take()).toEqual([]);
		expect(s.runner.hiding.value).toBe(true);
		s.runner.setAd(false);
		expect(s.take()).toEqual(["seek 4700", "play"]);
		const { stage } = s.runner.game.value;
		expect(stage.kind === "phrase" && stage.turn.boxes).toEqual(["re", ""]);
	});

	it("begin: в рекламе, без строк и второй раз — ничего", () => {
		const s = setup();
		s.runner.setAd(true);
		s.runner.begin(deckOf());
		s.runner.setAd(false);
		s.runner.begin(deckOf([]));
		expect(s.runner.deck.value).toBeNull();
		s.runner.send("next");
		const deck = deckOf();
		s.runner.begin(deck);
		s.runner.begin(deckOf());
		expect(s.runner.deck.value).toBe(deck);
		expect(s.take()).toEqual(["seek 0", "play"]);
	});

	it("«Skip» виден по кадрам и ведёт к фразе", () => {
		const s = setup();
		expect(s.runner.skippable.value).toBe(false);
		s.runner.begin(deckOf());
		s.frame(100);
		expect(s.runner.skippable.value).toBe(true);
		s.frame(1800);
		expect(s.runner.skippable.value).toBe(false);
		s.hear(0);
		s.say("red cats");
		expect(s.runner.skippable.value).toBe(true);
		s.take();
		s.runner.send("skip");
		expect(s.take()).toEqual(["seek 14700", "play"]);
		expect(s.runner.skippable.value).toBe(false);
	});

	it("hiding и «I was right» по стадиям", () => {
		const s = setup();
		const hiding = () => s.runner.hiding.value;
		expect([hiding(), s.runner.passable.value]).toEqual([true, false]);
		s.runner.begin(deckOf());
		expect(hiding()).toBe(true);
		s.hear(0);
		expect(hiding()).toBe(true);
		s.runner.fill(0, ["bad"]);
		s.runner.send("check");
		expect([hiding(), s.runner.passable.value]).toEqual([false, true]);
		s.runner.setAd(true);
		expect(hiding()).toBe(false);
		s.runner.setAd(false);
		s.runner.send("next");
		s.hear(1);
		s.say("blue dogs");
		expect(hiding()).toBe(false);
	});

	it("второй круг — пока ошибок не останется", () => {
		const s = setup();
		s.runner.begin(deckOf());
		s.hear(0);
		s.say("bad cats");
		s.hear(1);
		s.say("blue dogs");
		const missed = () => {
			const { stage } = s.runner.game.value;
			return stage.kind === "finished" ? stage.summary.missed : null;
		};
		expect(missed()).toEqual([0]);
		s.runner.send("practiceMissed");
		s.hear(0);
		s.say("red cats");
		expect(missed()).toEqual([]);
	});

	it("запустили мимо игры — пауза; после stop — тишина", () => {
		const s = setup();
		s.runner.begin(deckOf());
		s.hear(0);
		s.take();
		s.runner.external();
		expect(s.take()).toEqual(["pause"]);
		s.runner.stop();
		s.run();
		s.frame(7300);
		s.runner.external();
		s.runner.send("again");
		s.runner.setAd(true);
		s.runner.begin(deckOf());
		expect(s.take()).toEqual([]);
		expect(s.runner.ad.value).toBe(false);
	});
});
