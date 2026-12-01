import { describe, expect, it } from "vitest";
import { buildDeck } from "../../src/core/practice/deck";
import {
	createGame,
	type Deck,
	type Game,
	type GameEvent,
	step,
} from "../../src/core/practice/game";
import { resumeOf, saveRun } from "../../src/core/practice/memory";
import {
	shareOf as countOf,
	partOf,
	resumeShare,
} from "../../src/core/practice/share";

const shareOf = (game: Game, deck: Deck | null) => {
	const now = countOf(game, deck);
	return now && partOf(now);
};
const deckOf = (texts: string[]): Deck =>
	buildDeck({
		cues: texts.map((text, k) => ({
			id: String(k),
			startMs: k * 10_000,
			endMs: k * 10_000 + 2000,
			text,
		})),
		repeats: "play",
		level: "all",
		asr: false,
	});
const many = (n: number) =>
	deckOf(Array.from({ length: n }, (_, k) => `line w${k}`));
const send = (game: Game, deck: Deck, event: GameEvent) =>
	step(game, event, deck).game;
const begin = (deck: Deck) =>
	send(createGame(), deck, { type: "start", seekMs: 0, nowMs: 0, at: 0 });
function write(game: Game, deck: Deck, wrong = false): Game {
	let now = game;
	for (let guard = 0; guard < 20 && !("turn" in now.stage); guard++) {
		if (!("target" in now.stage)) throw new Error(now.stage.kind);
		const ms = deck.phrases[now.stage.target]?.fromMs ?? 0;
		now = send(now, deck, { type: "frame", ms, at: 1e6 });
	}
	if (!("turn" in now.stage)) throw new Error(now.stage.kind);
	const words = deck.phrases[now.stage.turn.index]?.words ?? [];
	now = send(now, deck, {
		type: "fill",
		box: 0,
		words: wrong ? ["zzz"] : words,
	});
	return send(now, deck, { type: "check", nowMs: 0, at: 0 });
}
const next = (game: Game, deck: Deck) =>
	send(game, deck, {
		type: "next",
		nowMs: "turn" in game.stage ? game.stage.turn.index * 10_000 + 1900 : 0,
		at: 0,
	});

describe("полоска прогресса", () => {
	it("растёт по строкам, на последней проверенной — до конца", () => {
		const deck = many(4);
		let game = begin(deck);
		expect(shareOf(createGame(), null)).toBeNull();
		const seen = [shareOf(game, deck)];
		for (let k = 0; k < 4; k++) {
			game = write(game, deck);
			seen.push(shareOf(game, deck));
			game = next(game, deck);
			seen.push(shareOf(game, deck));
		}
		expect(seen).toEqual([0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1]);
	});
	it("повторы и напевки не в счёт: звучат сами", () => {
		const deck = deckOf(["red cats", "oh yeah", "red cats", "blue dogs"]);
		expect(shareOf(write(begin(deck), deck), deck)).toBe(0.5);
	});
	it("перепрыгнутое из остатка уходит", () => {
		const deck = many(10);
		const game = next(write(begin(deck), deck), deck);
		const far = send(game, deck, { type: "jump", ms: 88_000, at: 0 });
		expect(shareOf(far, deck)).toBe(0.5);
	});
	it("второй проход — по ошибкам, круг — по кругу", () => {
		const deck = many(2);
		let game = begin(deck);
		for (let k = 0; k < 2; k++) game = next(write(game, deck, true), deck);
		expect(shareOf(game, deck)).toBe(1);
		game = send(game, deck, { type: "practiceMissed", at: 0 });
		expect(shareOf(game, deck)).toBe(0);
		expect(shareOf(write(game, deck), deck)).toBe(0.5);
		const long = many(45);
		expect(shareOf(write(begin(long), long), long)).toBe(1 / 20);
	});
	it("на старте — где остановились", () => {
		const deck = many(4);
		const game = next(write(begin(deck), deck), deck);
		const run = saveRun(game, deck, { full: true, asked: 2, correct: 2 });
		const row = { key: "k", updatedAt: 1, lines: [], ...(run && { run }) };
		const resume = resumeOf(row, deck);
		expect(resume && resumeShare(resume)).toEqual({ done: 1, total: 4 });
	});
});
