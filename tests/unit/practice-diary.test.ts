import { afterEach, describe, expect, it, vi } from "vitest";
import type { AsrWord } from "../../src/core/asr";
import type { Cue } from "../../src/core/cues";
import type { NewPeek } from "../../src/core/diary";
import { buildDeck } from "../../src/core/practice/deck";
import { keepDiary, missedCue } from "../../src/core/practice/diary";
import { createPracticeRunner } from "../../src/core/practice/runner";
import type { Answer } from "../../src/core/practice/stats";

const texts = ["red cats", "blue dogs", "Red cats!", "green birds"];
const cues: Cue[] = texts.map((text, k) => ({
	id: String(k),
	startMs: 5000 + k * 10_000,
	endMs: 7000 + k * 10_000,
	text,
}));
const deckOf = (list: Cue[], words?: AsrWord[]) =>
	buildDeck({
		cues: list,
		...(words && { words }),
		repeats: "play",
		level: "all",
		asr: true,
	});
const deck = deckOf(cues);
const answer = (index: number, extra: Partial<Answer> = {}): Answer => ({
	index,
	key: deck.phrases[index]?.key ?? "",
	asked: 2,
	correct: 1,
	right: false,
	kind: "wrong",
	revealed: false,
	forgiven: false,
	ms: 0,
	...extra,
});

afterEach(() => void vi.restoreAllMocks());

describe("missedCue", () => {
	it("ошибка и Show Me — реплика, остальное — нет", () => {
		expect(missedCue(answer(1), deck, cues)).toBe(cues[1]);
		expect(
			missedCue(answer(1, { kind: "help", revealed: true }), deck, cues),
		).toBe(cues[1]);
		for (const extra of [
			{ kind: "right", right: true },
			{ kind: "help" },
			{ kind: "right", forgiven: true },
			{ kind: "help", forgiven: true },
		] as const)
			expect(missedCue(answer(1, extra), deck, cues)).toBeNull();
	});

	it("повтор строки — в её первую реплику", () =>
		expect(missedCue(answer(2), deck, cues)).toBe(cues[0]));

	it("части автосубтитров — исходная реплика; нынешний текст важнее прежнего", () => {
		const words = Array.from({ length: 14 }, (_, i) => ({
			text: `w${i}`,
			startMs: 1000 + i * 300 + (i >= 8 ? 2000 : 0),
			endMs: 1250 + i * 300 + (i >= 8 ? 2000 : 0),
		}));
		const cue: Cue = {
			id: "0-13",
			startMs: 1000,
			endMs: 7200,
			text: words.map(({ text }) => text).join(" "),
		};
		const parts = deckOf([cue], words);
		expect(parts.phrases).toHaveLength(2);
		const second = answer(1, { key: parts.phrases[1]?.key ?? "" });
		expect(missedCue(second, parts, [cue])).toBe(cue);
		const fresh = { ...cue, text: `${cue.text}.` };
		expect(missedCue(second, parts, [fresh])).toBe(fresh);
	});

	it("реплику сменила нарезка LLM — нынешняя по времени; ничего рядом — прежняя", () => {
		const llm: Cue = {
			id: "0-9",
			startMs: 14_000,
			endMs: 19_000,
			text: "Blue dogs and more.",
		};
		const far = { ...llm, id: "90-99", startMs: 90_000, endMs: 95_000 };
		expect(missedCue(answer(1), deck, [llm, far])).toBe(llm);
		expect(missedCue(answer(1), deck, [far])).toBe(cues[1]);
		expect(missedCue(answer(1), deck, [])).toBe(cues[1]);
	});

	it("строки нет в колоде — ничего", () =>
		expect(missedCue(answer(1, { key: "нет" }), deck, cues)).toBeNull());
});

describe("keepDiary", () => {
	const TRACK = { videoKey: "youtube:a", trackKey: "youtube:a:en.asr" };

	function setup(
		track: typeof TRACK | null = TRACK,
		notePeek = async () => {},
	) {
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
		const noted: NewPeek[] = [];
		keepDiary({
			runner,
			store: {
				notePeek: async (peek) => {
					noted.push(peek);
					await notePeek();
				},
			},
			track: () => track,
			cues: () => cues,
		});
		const frame = (to: number) => {
			ms = to;
			at += 2000;
			runner.frame(to);
		};
		runner.begin(deck);
		return {
			runner,
			noted,
			ids: () => noted.map(({ cueId }) => cueId),
			hear: (k: number) => {
				frame(4800 + k * 10_000);
				frame(7200 + k * 10_000);
			},
			check: (text: string) => {
				runner.fill(0, text.split(" "));
				runner.send("check");
			},
		};
	}

	it("на «Next», а не на «Check»; всё, что нужно дневнику", () => {
		const s = setup();
		s.hear(0);
		s.check("red dogs");
		expect(s.noted).toEqual([]);
		s.runner.send("next");
		expect(s.noted).toEqual([
			{
				...TRACK,
				cueId: "0",
				text: "red cats",
				startMs: 5000,
				endMs: 7000,
			},
		]);
	});

	it("верно, слово-подсказка и «I was right» — нет; Show Me и второй круг — да", () => {
		const s = setup();
		s.hear(0);
		s.check("red dogs");
		s.runner.send("iWasRight");
		s.runner.send("next");
		s.hear(1);
		s.runner.send("showMe");
		s.runner.send("check");
		s.runner.send("next");
		expect(s.ids()).toEqual(["1"]);
		s.hear(3);
		s.runner.send("word");
		s.runner.send("word");
		s.runner.send("check");
		s.runner.send("next");
		expect(s.ids()).toEqual(["1"]);
		s.runner.send("practiceMissed");
		s.hear(1);
		s.check("blue cats");
		s.runner.send("next");
		expect(s.ids()).toEqual(["1", "1"]);
	});

	it("ошибка в припеве дважды — обе в одну реплику", () => {
		const s = setup();
		s.hear(0);
		s.check("red dogs");
		s.runner.send("next");
		s.hear(1);
		s.check("blue dogs");
		s.runner.send("next");
		s.hear(2);
		s.check("red dogs");
		s.runner.send("next");
		expect(s.ids()).toEqual(["0", "0"]);
	});

	it("убранная строка и чужая дорожка — нет", () => {
		const s = setup();
		s.hear(0);
		s.runner.send("muteLine");
		expect(s.noted).toEqual([]);
		const other = setup(null);
		other.hear(0);
		other.check("red dogs");
		other.runner.send("next");
		expect(other.noted).toEqual([]);
	});

	it("сбой записи игру не ломает", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const s = setup(TRACK, async () => {
			throw new Error("нет БД");
		});
		s.hear(0);
		s.check("red dogs");
		s.runner.send("next");
		await new Promise((done) => setTimeout(done));
		expect(warn).toHaveBeenCalledTimes(1);
		expect(s.runner.game.value.stage.kind).toBe("lead");
	});
});
