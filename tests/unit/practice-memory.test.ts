import { describe, expect, it } from "vitest";
import {
	type AsrWord,
	asrCueId,
	llmPhrases,
	phrasesOf,
} from "../../src/core/asr";
import type { Cue } from "../../src/core/cues";
import { buildDeck } from "../../src/core/practice/deck";
import {
	createGame,
	type Deck,
	type Game,
	nextRoundOf,
	step,
} from "../../src/core/practice/game";
import {
	applyPatch,
	type PracticeLine,
	type PracticeRow,
	resumeOf,
	type SavedRun,
	saveRun,
} from "../../src/core/practice/memory";
import { summarize } from "../../src/core/practice/stats";

function deepFreeze<T>(value: T): T {
	if (value && typeof value === "object" && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const inner of Object.values(value)) deepFreeze(inner);
	}
	return value;
}
const deckOf = (cues: Cue[], words?: AsrWord[]): Deck =>
	buildDeck({
		cues,
		...(words && { words }),
		repeats: "play",
		level: "all",
		asr: !!words,
	});
const song = (texts: string[]) =>
	deckOf(
		texts.map((text, k) => ({
			id: String(k),
			startMs: k * 2000,
			endMs: k * 2000 + 1500,
			text,
		})),
	);
const long = song(Array.from({ length: 45 }, (_, k) => `line w${k}`));

const send = (game: Game, deck: Deck, event: Parameters<typeof step>[1]) =>
	step(game, event, deck).game;
const begin = (deck: Deck) =>
	send(createGame(), deck, { type: "start", seekMs: 0, nowMs: 0, at: 0 });
/** Ответить на следующую спрошенную фразу. */
function reply(game: Game, deck: Deck, wrong = false): Game {
	let now = game;
	for (let guard = 0; guard < 20 && !("turn" in now.stage); guard++) {
		if (!("target" in now.stage)) throw new Error(now.stage.kind);
		const ms = deck.phrases[now.stage.target]?.fromMs ?? 0;
		now = send(now, deck, { type: "frame", ms, at: 1e6 });
	}
	if (!("turn" in now.stage)) throw new Error(now.stage.kind);
	const phrase = deck.phrases[now.stage.turn.index];
	if (!phrase) throw new Error("нет фразы");
	const words = wrong ? ["zzz"] : phrase.words;
	now = send(now, deck, { type: "fill", box: 0, words });
	const nowMs = phrase.endMs - 1;
	now = send(now, deck, { type: "check", nowMs, at: 0 });
	return send(now, deck, { type: "next", nowMs, at: 0 });
}
function play(deck: Deck, n: number, wrong: number[] = [], game = begin(deck)) {
	let now = game;
	for (let k = 0; k < n; k++) now = reply(now, deck, wrong.includes(k));
	return now;
}
const TOTALS = { full: true, asked: 10, correct: 8 };
const rowOf = (run: SavedRun | null, known: Iterable<string> = []) => {
	const lines: PracticeLine[] = [...known].map((key) => ({
		key,
		tries: 1,
		right: true,
	}));
	const row = { key: "k", updatedAt: 1, lines, ...(run && { run }) };
	return JSON.parse(JSON.stringify(row)) as PracticeRow;
};
const reload = (game: Game, deck: Deck, next = deck) =>
	resumeOf(deepFreeze(rowOf(saveRun(game, deck, TOTALS), game.known)), next);
function must<T>(value: T | null): T {
	if (value === null) throw new Error("продолжать нечего");
	return value;
}

describe("applyPatch", () => {
	it("новая запись и попытки", () => {
		const a = applyPatch(null, "k", { answer: { key: "a", right: false } }, 5);
		expect(a).toEqual({
			key: "k",
			updatedAt: 5,
			lines: [{ key: "a", tries: 1, right: false }],
		});
		const b = applyPatch(
			deepFreeze(a),
			"k",
			{ answer: { key: "a", right: true } },
			6,
		);
		expect(b.lines).toEqual([{ key: "a", tries: 2, right: true }]);
	});
	it("новый проход снимает зачёт до ответа, попытки остаются", () => {
		const row = deepFreeze(rowOf(null, ["a", "b"]));
		const next = applyPatch(
			row,
			"k",
			{ restart: true, answer: { key: "a", right: true } },
			1,
		);
		expect(next.lines).toEqual([
			{ key: "a", tries: 2, right: true },
			{ key: "b", tries: 1, right: false },
		]);
	});
	it("рекорд — больший, проход убирается только null", () => {
		const run = saveRun(play(long, 1), long, TOTALS);
		const row = deepFreeze({ ...rowOf(run), best: 0.8, blur: true });
		expect(applyPatch(row, "k", { best: 0.5 }, 1)).toMatchObject({
			best: 0.8,
			blur: true,
			run: {},
		});
		expect(applyPatch(row, "k", { best: 0.9 }, 1).best).toBe(0.9);
		expect(applyPatch(row, "k", { run: null }, 1)).not.toHaveProperty("run");
		expect(applyPatch(row, "k", { blur: false }, 1).blur).toBe(false);
	});
	it("строки constructor и __proto__", () => {
		let row: PracticeRow | null = null;
		for (const key of ["constructor", "__proto__", "constructor"])
			row = applyPatch(row, "k", { answer: { key, right: true } }, 1);
		expect(row?.lines.map((l) => [l.key, l.tries])).toEqual([
			["constructor", 2],
			["__proto__", 1],
		]);
	});
});

describe("туда и обратно", () => {
	it("посреди круга — следующая фраза, круг прежний", () => {
		const r = must(reload(play(long, 5, [2]), long));
		expect(r).toMatchObject({ to: "clip", target: 5, totals: TOTALS });
		expect(r.deck.rounds).toEqual(long.rounds);
		const { to, target, deck } = r;
		const at = send(r.game, deck, { type: "resume", to, target, at: 0 });
		const done = play(deck, 15, [], at);
		expect(done.stage).toMatchObject({
			kind: "finished",
			summary: { phrases: 20, missed: [2] },
		});
	});
	it("второй круг — что осталось", () => {
		const results = play(long, 20, [2, 7]);
		const missed = send(results, long, { type: "practiceMissed", at: 0 });
		const r = must(reload(reply(missed, long), long));
		expect(r).toMatchObject({ to: "missed", target: 7, left: 1 });
		expect(r.game.answers).toHaveLength(1);
	});
	it("итоги с ошибками и со следующим кругом", () => {
		const r = must(reload(play(long, 20, [2]), long));
		expect(r).toMatchObject({ to: "results", target: null });
		expect(summarize(r.game.answers).missed).toEqual([2]);
		expect(nextRoundOf(r.game, r.deck)).toBe(1);
		expect(must(reload(play(long, 20), long)).to).toBe("results");
	});
	it("всё пройдено — продолжать нечего", () => {
		const two = song(["red cats", "blue dogs"]);
		const done = play(two, 2);
		expect(saveRun(done, two, TOTALS)).toBeNull();
		expect(reload(done, two)).toBeNull();
		expect(reload(play(two, 2, [1]), two)?.to).toBe("results");
	});
	it("засчитанный повтор не спрашивается", () => {
		const deck = song(["red cats", "blue dogs", "red cats", "green birds"]);
		expect(must(reload(play(deck, 2), deck)).target).toBe(3);
		expect(must(reload(play(deck, 2, [0]), deck)).target).toBe(2);
	});
	it("мусор — продолжать нечего", () => {
		const run = saveRun(play(long, 5), long, TOTALS);
		if (!run) throw new Error("нет прохода");
		expect(resumeOf(rowOf({ ...run, round: 9 }), long)).toBeNull();
		expect(resumeOf(rowOf({ ...run, rounds: [] }), long)).toBeNull();
		expect(resumeOf(rowOf(run), song([]))).toBeNull();
		expect(resumeOf(null, long)).toBeNull();
		expect(resumeOf(rowOf(null), long)).toBeNull();
	});
	it("одновременные и вложенные реплики: следующая не пропущена", () => {
		const cue = (id: string, startMs: number, endMs: number, text: string) => ({
			id,
			startMs,
			endMs,
			text,
		});
		const deck = deckOf([
			cue("0", 1000, 6000, "red cats"),
			cue("1", 1000, 3000, "blue dogs"),
			cue("2", 4000, 5000, "green birds"),
			cue("3", 7000, 8000, "slow fish"),
		]);
		for (const k of [0, 1, 2])
			expect(must(reload(play(deck, k + 1), deck)).target).toBe(k + 1);
	});
});

describe("перенарезка автосубтитров", () => {
	// 300 слов: шаг 300 мс, каждые 10 слов пауза.
	let at = 0;
	const words: AsrWord[] = Array.from({ length: 300 }, (_, i) => {
		at += i % 10 ? 300 : 900;
		return { text: `w${i}`, startMs: at, endMs: at + 250 };
	});
	const cut = (size: number): Cue[] => {
		const cues: Cue[] = [];
		for (let from = 0; from < words.length; from += size) {
			const part = words.slice(from, from + size);
			cues.push({
				id: asrCueId(from, from + part.length - 1),
				startMs: part[0]?.startMs ?? 0,
				endMs: part.at(-1)?.endMs ?? 0,
				text: part.map((w) => w.text).join(" "),
			});
		}
		return cues;
	};
	const llm = llmPhrases(
		cut(10)
			.slice(0, 12)
			.map((cue) => [cue.id, { en: cue.text }] as const),
	);
	const source = deckOf(cut(6), words);
	const targets: [string, Deck][] = [
		["та же", source],
		["по 10", deckOf(cut(10), words)],
		["по 4", deckOf(cut(4), words)],
		["по 18, делённые", deckOf(cut(18), words)],
		["по 18, целые", deckOf(cut(18))],
		["часть — от LLM", deckOf(phrasesOf(cut(6), words, llm), words)],
	];
	it.each(targets)("место и круги целы: %s", (_, next) => {
		expect(source.rounds.length).toBeGreaterThan(1);
		let game = begin(source);
		for (let k = 0; k < 19; k++) {
			game = reply(game, source);
			const r = must(reload(game, source, next));
			const done = source.phrases[k];
			// Граница круга попала внутрь фразы: она вся в следующем круге, этот кончился.
			const at = r.target ?? r.deck.rounds[1]?.from ?? -1;
			expect(r.to).toBe(r.target === null ? "results" : "clip");
			const target = next.phrases[at];
			if (!done || !target) throw new Error("нет фразы");
			// Не перескочили: до цели нет непройденных слов; не откатились дальше одной фразы.
			const before = next.phrases[at - 1];
			expect(before?.startMs ?? 0).toBeLessThanOrEqual(done.endMs);
			expect(target.endMs).toBeGreaterThan(done.endMs);
			expect(r.deck.rounds).toHaveLength(source.rounds.length);
			for (const { from, to } of r.deck.rounds)
				expect(to).toBeGreaterThan(from);
			expect(at).toBeGreaterThanOrEqual(r.deck.rounds[0]?.from ?? 0);
			expect([...r.game.known]).toEqual([...game.known]);
			expect(r.totals).toEqual(TOTALS);
		}
	});
	it("ошибка остаётся на том же месте, две в одной фразе — одна", () => {
		const next = deckOf(cut(12), words);
		const r = must(reload(play(source, 6, [2, 3]), source, next));
		expect(summarize(r.game.answers).missed).toEqual([1]);
		const results = play(source, 20, [2, 3]);
		const missed = send(results, source, { type: "practiceMissed", at: 0 });
		const half = must(reload(reply(missed, source), source, next));
		expect(half).toMatchObject({ to: "missed", left: 1, target: 1 });
	});
	it("исправленная ошибка не воскресает", () => {
		const texts = ["red cats", "blue dogs", "red cats", "green birds"];
		const deck = song(texts);
		const other = song(["red", "blue dogs", "cats red", "green birds"]);
		const game = play(deck, 3, [0]);
		expect(summarize(game.answers).missed).toEqual([]);
		const r = must(reload(game, deck, other));
		expect(summarize(r.game.answers).missed).toEqual([]);
	});
});

describe("записи Д4", () => {
	it("у ответа нет группы и времени — восстанавливаются", () => {
		const run = saveRun(play(long, 3, [1]), long, TOTALS);
		if (!run) throw new Error("нет прохода");
		const answers = run.answers.map(({ kind: _, ms: __, ...old }) => old);
		const r = must(resumeOf(rowOf({ ...run, answers }), long));
		expect(r.game.answers.map((a) => [a.kind, a.ms])).toEqual([
			["right", 0],
			["wrong", 0],
			["right", 0],
		]);
	});
});
