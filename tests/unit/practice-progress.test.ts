import { signal } from "@preact/signals";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDeck } from "../../src/core/practice/deck";
import type { Deck } from "../../src/core/practice/game";
import {
	applyPatch,
	type PracticePatch,
	type PracticeRow,
	type PracticeStore,
	resumeOf,
} from "../../src/core/practice/memory";
import { createProgress } from "../../src/core/practice/progress";
import { createPracticeRunner } from "../../src/core/practice/runner";

const KEY = "youtube:a:en.human";
const tick = () => new Promise((done) => setTimeout(done));
const deckOf = (n: number, fromMs?: number): Deck =>
	buildDeck({
		cues: Array.from({ length: n }, (_, k) => ({
			id: String(k),
			startMs: k * 2000,
			endMs: k * 2000 + 1500,
			text: `line w${k}`,
		})),
		...(fromMs !== undefined && { fromMs }),
		repeats: "play",
		level: "all",
		asr: false,
	});

/** Хранилище одно на все «перезагрузки». */
function storage(start: PracticeRow | null = null) {
	let row = start;
	const patches: PracticePatch[] = [];
	const store: PracticeStore = {
		getPractice: async () => row,
		patchPractice: async (key, patch) => {
			patches.push(patch);
			row = applyPatch(row, key, patch, 1);
		},
	};
	return { store, patches, row: () => row };
}

const opened: (() => void)[] = [];
afterEach(() => {
	for (const close of opened.splice(0)) close();
	vi.restoreAllMocks();
});

function open(store: PracticeStore, lyric = false) {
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
		now: () => {
			at += 2000;
			return at;
		},
	});
	const blur = signal(lyric);
	const trackKey = signal<string | null>(KEY);
	const progress = createProgress({ store, trackKey, runner, blur });
	opened.push(progress.destroy);
	const turn = () => {
		const deck = runner.deck.peek();
		for (let guard = 0; guard < 20; guard++) {
			const { stage } = runner.game.peek();
			if ("turn" in stage) return deck?.phrases[stage.turn.index];
			if (!("target" in stage)) return;
			ms = deck?.phrases[stage.target]?.fromMs ?? 0;
			runner.frame(ms);
		}
	};
	const write = (wrong = false) => {
		const phrase = turn();
		if (!phrase) throw new Error(runner.game.peek().stage.kind);
		ms = phrase.endMs - 1;
		runner.fill(0, wrong ? ["zzz"] : phrase.words);
		runner.send("check");
	};
	return {
		runner,
		progress,
		blur,
		trackKey,
		turn,
		write,
		at: (to: number) => {
			ms = to;
		},
		jump: (to: number) => {
			runner.scrub();
			ms = to;
			runner.jump(to);
		},
		kind: () => runner.game.peek().stage.kind,
		reply: (wrong = false) => {
			write(wrong);
			runner.send("next");
		},
		start: (deck: Deck, how: "start" | "here" = "start") => {
			progress.begin({ full: how === "start", asked: 0, correct: 0 }, true);
			runner.begin(deck, how);
		},
		resume: (deck: Deck) => {
			const saved = resumeOf(progress.row.peek(), deck);
			if (!saved) return null;
			progress.begin(saved.totals, false);
			runner.resume(saved);
			return saved;
		},
	};
}
async function load(store: PracticeStore, lyric = false) {
	const s = open(store, lyric);
	await tick();
	return s;
}
const wrongAt = (k: number) => k % 7 === 3;

describe("перезагрузка", () => {
	it("после каждого «Next» — следующая фраза, рекорд тот же", async () => {
		const deck = deckOf(45);
		const plain = storage();
		const one = await load(plain.store);
		one.start(deck);
		for (let k = 0; k < 45; k++) {
			if (one.kind() === "finished") one.runner.send("nextRound");
			one.reply(wrongAt(k));
		}
		expect(plain.row()?.best).toBeGreaterThan(0.5);

		const broken = storage();
		for (let k = 0; k < 45; k++) {
			const s = await load(broken.store);
			if (k) expect(s.resume(deck)).not.toBeNull();
			else s.start(deck);
			if (s.kind() === "finished") s.runner.send("nextRound");
			expect(s.turn()?.id).toBe(String(k));
			s.reply(wrongAt(k));
		}
		expect(broken.row()?.best).toBe(plain.row()?.best);
		expect(broken.row()?.lines).toEqual(plain.row()?.lines);
		expect(broken.row()?.run).toEqual(plain.row()?.run);
	});

	it("проверена без «Next» — эта же фраза", async () => {
		const { store } = storage();
		const a = await load(store);
		a.start(deckOf(5));
		a.reply();
		a.write();
		expect(a.kind()).toBe("marked");
		const b = await load(store);
		expect(b.resume(deckOf(5))?.target).toBe(1);
	});

	it("второй круг до конца: прохода нет, рекорд не изменился", async () => {
		const { store, row } = storage();
		const a = await load(store);
		a.start(deckOf(4));
		for (let k = 0; k < 4; k++) a.reply(k < 2);
		expect(row()?.best).toBe(0.5);
		const b = await load(store);
		expect(b.resume(deckOf(4))?.to).toBe("results");
		b.runner.send("practiceMissed");
		b.reply();
		const c = await load(store);
		expect(c.resume(deckOf(4))).toMatchObject({ to: "missed", left: 1 });
		c.reply();
		expect(c.kind()).toBe("finished");
		expect(row()).not.toHaveProperty("run");
		expect(row()?.best).toBe(0.5);
	});
});

describe("проходы", () => {
	it("«с места» рекорд не пишет", async () => {
		const { store, row } = storage();
		const s = await load(store);
		s.at(4000);
		s.start(deckOf(4, 4000), "here");
		s.reply();
		s.reply();
		expect(s.kind()).toBe("finished");
		expect(row()).not.toHaveProperty("best");
	});
	it("меньший рекорд не затирает больший", async () => {
		const { store, row } = storage();
		for (const wrong of [false, true]) {
			const s = await load(store);
			s.start(deckOf(2));
			s.reply();
			s.reply(wrong);
		}
		expect(row()?.best).toBe(1);
	});
	it("новый проход до ответа запись не меняет, потом снимает зачёт", async () => {
		const { store, row, patches } = storage();
		const a = await load(store);
		a.start(deckOf(5));
		a.reply();
		a.reply();
		const before = row();
		const b = await load(store);
		b.start(deckOf(5));
		b.turn();
		expect(row()).toBe(before);
		b.reply(true);
		expect(row()?.lines.map((l) => [l.tries, l.right])).toEqual([
			[2, false],
			[1, false],
		]);
		b.reply();
		expect(patches.map((p) => !!p.restart)).toEqual([true, false, true, false]);
	});
	it("рекорд для итогов: прежний, потом новый", async () => {
		const { store } = storage({ key: KEY, updatedAt: 1, lines: [], best: 0.5 });
		const s = await load(store);
		expect(s.progress.best.value).toEqual({ value: 0.5, fresh: false });
		s.start(deckOf(2));
		s.reply();
		s.reply();
		expect(s.progress.best.value).toEqual({ value: 1, fresh: true });
		const worse = await load(store);
		worse.start(deckOf(2));
		worse.reply();
		worse.reply(true);
		expect(worse.progress.best.value).toEqual({ value: 1, fresh: false });
	});
	it("ключ замирает на «Start»", async () => {
		const keys: string[] = [];
		const s = await load({
			getPractice: async () => null,
			patchPractice: async (key) => void keys.push(key),
		});
		s.start(deckOf(3));
		s.trackKey.value = "youtube:b:en.human";
		s.reply();
		expect(keys).toEqual([KEY]);
	});
	it("ошибка записи игру не ломает; после destroy записей нет", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const patchPractice = vi.fn(async () => {
			throw new Error("нет");
		});
		const s = await load({ getPractice: async () => null, patchPractice });
		s.start(deckOf(3));
		s.reply();
		await tick();
		expect(warn).toHaveBeenCalledTimes(1);
		s.progress.destroy();
		s.reply();
		expect(patchPractice).toHaveBeenCalledTimes(1);
	});
	it("ошибка чтения — играем без прошлого", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const s = open({
			getPractice: async () => {
				throw new Error("нет");
			},
			patchPractice: async () => {},
		});
		expect(s.progress.ready.value).toBe(false);
		await tick();
		expect(s.progress.ready.value).toBe(true);
		expect(s.progress.row.value).toBeNull();
	});
});

describe("убранное", () => {
	it("пишется сразу и без ответа прежнее место не трогает", async () => {
		const { store, row, patches } = storage();
		const a = await load(store);
		a.start(deckOf(5));
		a.reply();
		const run = row()?.run;
		const b = await load(store);
		b.start(deckOf(5));
		b.turn();
		b.runner.send("muteLine");
		expect(patches.at(-1)).toEqual({
			muted: { words: [], lines: ["line w0"] },
		});
		expect(row()?.run).toBe(run);
		b.reply();
		expect(patches.at(-1)).toMatchObject({ restart: true });
	});
	it("после перезагрузки помнится, строка не спрашивается", async () => {
		const { store } = storage();
		const a = await load(store);
		a.start(deckOf(5));
		a.reply();
		a.turn();
		a.runner.send("muteLine");
		const b = await load(store);
		const muted = b.progress.row.value?.muted;
		if (!muted) throw new Error("не записалось");
		expect(b.resume({ ...deckOf(5), muted })?.target).toBe(2);
	});
	it("последняя строка убрана: проход закончен, рекорд без неё", async () => {
		const { store, row } = storage();
		const s = await load(store);
		s.start(deckOf(2));
		s.reply();
		s.turn();
		s.runner.send("muteLine");
		expect(row()?.best).toBe(1);
		expect(row()).not.toHaveProperty("run");
	});
	it("возврат пишется и виден сразу", async () => {
		const start = {
			key: KEY,
			updatedAt: 1,
			lines: [],
			muted: { words: ["a"], lines: [] },
		};
		const { store, patches } = storage(start);
		const s = await load(store);
		s.progress.setMuted({ words: [], lines: [] });
		expect(s.progress.row.value?.muted?.words).toEqual([]);
		expect(patches).toEqual([{ muted: { words: [], lines: [] } }]);
	});
});

describe("ползунок", () => {
	it("перепрыгнули строку — рекорда нет; вернулись — есть", async () => {
		const skip = storage();
		const a = await load(skip.store);
		a.start(deckOf(4));
		a.reply();
		a.jump(4000);
		a.reply();
		a.reply();
		expect(a.kind()).toBe("finished");
		expect(skip.row()).not.toHaveProperty("best");

		const back = storage();
		const b = await load(back.store);
		b.start(deckOf(4));
		b.reply();
		b.jump(4000);
		b.reply();
		b.jump(1900);
		expect(b.turn()?.id).toBe("1");
		b.reply();
		b.turn();
		b.reply();
		expect(b.kind()).toBe("finished");
		expect(back.row()?.best).toBe(1);
	});
	it("после перезагрузки — с нового места, пропущенное не вернулось", async () => {
		const { store } = storage();
		const a = await load(store);
		a.start(deckOf(6));
		a.reply();
		a.jump(6000);
		const b = await load(store);
		expect(b.resume(deckOf(6))?.target).toBe(3);
		b.jump(1900);
		expect(b.turn()?.id).toBe("1");
	});
	it("назад: отвеченное не спрашивается и после перезагрузки", async () => {
		const { store } = storage();
		const a = await load(store);
		a.start(deckOf(6));
		a.reply();
		a.reply(true);
		a.reply();
		const b = await load(store);
		b.resume(deckOf(6));
		b.jump(0);
		expect(b.turn()?.id).toBe("3");
	});
	it("до первого ответа нового прохода прежнее место цело", async () => {
		const { store, row } = storage();
		const a = await load(store);
		a.start(deckOf(6));
		a.reply();
		const before = row();
		const b = await load(store);
		b.start(deckOf(6));
		b.jump(6000);
		expect(row()).toBe(before);
		b.reply();
		expect(row()?.run).toMatchObject({ last: { key: "line w3" } });
	});
});

describe("размытие", () => {
	const row = (blur: boolean): PracticeRow => ({
		key: KEY,
		updatedAt: 1,
		lines: [],
		blur,
	});
	it("запись важнее названия; нет записи — по названию", async () => {
		expect((await load(storage(row(false)).store, true)).blur.value).toBe(
			false,
		);
		expect((await load(storage(row(true)).store)).blur.value).toBe(true);
		expect((await load(storage().store, true)).blur.value).toBe(true);
	});
	it("нажатое до ответа не перебивается", async () => {
		const { store, patches } = storage(row(false));
		const s = open(store);
		s.progress.setBlur(true);
		await tick();
		expect(s.blur.value).toBe(true);
		expect(patches).toEqual([{ blur: true }]);
	});
	it("нажатое до дорожки пишется, когда она придёт", async () => {
		const { store, patches } = storage(row(false));
		const s = open(store);
		s.trackKey.value = null;
		s.progress.setBlur(true);
		expect(patches).toEqual([]);
		s.trackKey.value = KEY;
		await tick();
		expect(patches).toEqual([{ blur: true }]);
		expect(s.blur.value).toBe(true);
	});
	it("поздний ответ чужого ключа отброшен", async () => {
		const answers = new Map<string, (row: PracticeRow | null) => void>();
		const s = open({
			getPractice: (key) => new Promise((done) => answers.set(key, done)),
			patchPractice: async () => {},
		});
		s.trackKey.value = "youtube:b:en.human";
		answers.get(KEY)?.(row(true));
		await tick();
		expect(s.progress.ready.value).toBe(false);
		expect(s.blur.value).toBe(false);
		answers.get("youtube:b:en.human")?.(null);
		await tick();
		expect(s.progress.ready.value).toBe(true);
	});
});
