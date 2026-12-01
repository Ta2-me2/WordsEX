import { describe, expect, it } from "vitest";
import type { Cue } from "../../src/core/cues";
import { buildDeck } from "../../src/core/practice/deck";
import { createGame } from "../../src/core/practice/game";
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

	it("с места: посреди фразы — её начало, между фразами — проигрыш", () => {
		const from = (ms: number) =>
			buildDeck({
				cues,
				fromMs: ms,
				repeats: "play",
				level: "all",
				asr: true,
			});
		const a = setup();
		a.frame(6000);
		a.runner.begin(from(6000), "here");
		expect(a.take()).toEqual(["seek 4700", "play"]);
		expect(a.kind()).toBe("phrase");
		const b = setup();
		b.frame(8000);
		b.runner.begin(from(8000), "here");
		expect(b.take()).toEqual(["play"]);
		expect(b.kind()).toBe("lead");
		const c = setup();
		c.frame(18_000);
		c.runner.begin(from(18_000), "here");
		expect(c.runner.deck.value).toBeNull();
		expect(c.take()).toEqual([]);
	});

	it("place — только на старте и не в рекламе", () => {
		const s = setup();
		s.frame(6000);
		expect(s.runner.place.value).toBe(6000);
		s.runner.setAd(true);
		s.frame(9000);
		expect(s.runner.refreshPlace()).toBe(6000);
		s.runner.setAd(false);
		expect(s.runner.refreshPlace()).toBe(9000);
		s.runner.begin(deckOf());
		s.frame(1000);
		expect(s.runner.refreshPlace()).toBe(9000);
		const stopped = setup();
		stopped.runner.stop();
		stopped.frame(6000);
		expect(stopped.runner.refreshPlace()).toBe(0);
	});

	it("следующий круг: сколько строк и команда", () => {
		const s = setup();
		const deck = deckOf();
		expect(s.runner.nextLines.value).toBe(0);
		s.runner.begin({
			...deck,
			rounds: [
				{ from: 0, to: 1 },
				{ from: 1, to: 2 },
			],
		});
		expect(s.runner.nextLines.value).toBe(0);
		s.hear(0);
		s.say("red cats");
		expect(s.kind()).toBe("finished");
		expect(s.runner.nextLines.value).toBe(1);
		s.take();
		s.runner.send("nextRound");
		expect(s.take()).toEqual(["seek 14700", "play"]);
		s.hear(1);
		s.say("blue dogs");
		expect(s.runner.nextLines.value).toBe(0);
	});

	it("resume — фраза сразу; второй раз и в рекламе ничего", () => {
		const s = setup();
		const deck = deckOf();
		const saved = {
			deck,
			game: createGame(["red cats"]),
			to: "clip" as const,
			target: 1,
			left: 0,
			totals: { full: true, asked: 2, correct: 2 },
		};
		s.runner.setAd(true);
		s.runner.resume(saved);
		expect(s.runner.deck.value).toBeNull();
		s.runner.setAd(false);
		s.runner.resume(saved);
		s.runner.resume(saved);
		expect(s.take()).toEqual(["seek 14700", "play"]);
		expect(s.runner.game.value.known.has("red cats")).toBe(true);
	});

	it("listen — только ответ и итоги, после команд плееру", () => {
		const s = setup();
		const seen: string[] = [];
		s.runner.listen(({ game, effects }) => {
			const kinds = effects.map((e) => e.type).join(" ");
			seen.push(`${game.stage.kind}: ${kinds} | ${s.take().join(" ")}`);
		});
		s.runner.begin(deckOf());
		s.hear(0);
		expect(seen).toEqual([]);
		s.take();
		s.say("red cats");
		s.hear(1);
		s.take();
		s.say("blue dogs");
		expect(seen).toEqual([
			"lead: record play | focus 1 play",
			"finished: record pause finished | focus 1 pause",
		]);
	});

	it("listen — слушателей несколько, по порядку", () => {
		const s = setup();
		const seen: string[] = [];
		s.runner.listen(() => seen.push("память"));
		s.runner.listen(() => seen.push("дневник"));
		s.runner.begin(deckOf());
		s.hear(0);
		s.say("red cats");
		expect(seen).toEqual(["память", "дневник"]);
	});

	it("доигрывание: страховка молчит, Пробел, фон и конец", () => {
		const s = setup();
		const deck = buildDeck({
			cues,
			durationMs: 30_000,
			repeats: "play",
			level: "all",
			asr: false,
		});
		s.runner.begin(deck);
		s.hear(0);
		s.say("red cats");
		s.hear(1);
		s.take();
		s.say("blue dogs");
		expect(s.take().at(-1)).toBe("play");
		s.frame(20_000);
		expect(s.take()).toEqual([]);
		s.runner.send("toggle");
		s.runner.send("toggle");
		expect(s.take()).toEqual(["pause", "play"]);
		s.runner.background(28_000, 1);
		expect(s.take()).toEqual([]);
		s.runner.background(29_400, 1);
		expect(s.take()).toEqual(["pause"]);
		s.frame(29_750);
		s.take();
		s.runner.send("toggle");
		expect(s.take()).toEqual([]);
	});

	it("ползунок: пока держат, игра видео не трогает; отпустили — место", () => {
		const s = setup();
		s.runner.begin(deckOf());
		s.hear(0);
		s.take();
		s.runner.jump(16_000);
		expect(s.take()).toEqual([]);
		s.runner.scrub();
		s.run();
		s.frame(12_000);
		s.runner.external();
		expect(s.take()).toEqual([]);
		s.runner.jump(13_000);
		expect(s.take()).toEqual(["play"]);
		expect(s.kind()).toBe("lead");
	});

	it("ползунок на старте выбирает место, в рекламе и втором проходе молчит", () => {
		const s = setup();
		s.runner.scrub();
		s.runner.jump(6000);
		expect(s.runner.place.value).toBe(6000);
		expect(s.runner.moved.value).toBe(true);
		expect(s.take()).toEqual(["pause"]);
		s.runner.begin(deckOf());
		s.runner.setAd(true);
		expect(s.runner.scrubbable.value).toBe(false);
		s.runner.setAd(false);
		s.hear(0);
		s.say("no");
		s.hear(1);
		s.say("blue dogs");
		expect(s.runner.scrubbable.value).toBe(true);
		s.runner.send("practiceMissed");
		expect(s.runner.scrubbable.value).toBe(false);
	});

	it("реклама посреди перетаскивания его отменяет", () => {
		const s = setup();
		s.runner.begin(deckOf());
		s.runner.scrub();
		s.runner.setAd(true);
		s.runner.setAd(false);
		s.take();
		s.runner.jump(16_000);
		expect(s.take()).toEqual([]);
	});
});
