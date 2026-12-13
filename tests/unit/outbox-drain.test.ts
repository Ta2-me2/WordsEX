import { describe, expect, it, vi } from "vitest";
import type { WordRow } from "../../src/core/collection";
import type { ExportDraft } from "../../src/core/export";
import type { OutboxRow, PackRow, RemoveItem } from "../../src/core/outbox";
import {
	createOutboxDrain,
	type OutboxStore,
} from "../../src/core/outbox-drain";
import type {
	BridgeResult,
	WordsOutbound,
	WordsSink,
} from "../../src/core/ports";
import type { VideoMeta } from "../../src/core/video";

const video: VideoMeta = {
	platform: "youtube",
	videoId: "v",
	title: "Видео",
	channel: "Канал",
	durationMs: 0,
};
const word = (id: string): WordRow => ({
	id,
	videoKey: "youtube:v",
	cueId: "1",
	startMs: 0,
	endMs: 1,
	term: id,
	lemmas: [id],
	meaning: "м",
	generalMeanings: [],
	example: "e",
	learning: "en",
	createdAt: 1,
});
const ITEM: RemoveItem = {
	learningCode: "en",
	nativeCode: "ru",
	deck: "Канал › Видео",
	term: "run",
};
/** Подпись записи для журнала вызовов: у `pack` нет `wordId`. */
const idOf = (row: OutboxRow) => (row.kind === "pack" ? "pack" : row.wordId);
const ok = (): BridgeResult<{ queued: string }> => ({
	ok: true,
	value: { queued: "x.wordspack" },
});
const fail = (code: string): BridgeResult<{ queued: string }> => ({
	ok: false,
	code,
	error: `ошибка ${code}`,
});

function setup(
	rows: OutboxRow[],
	push: (name: string) => BridgeResult<{ queued: string }> = ok,
	remove: () => BridgeResult<{ queued: string }> = ok,
	known: string[] = rows.flatMap((r) => (r.kind === "add" ? [r.wordId] : [])),
	draft: ExportDraft | null = null,
) {
	const queue = [...rows];
	const calls: string[] = [];
	const store: OutboxStore = {
		next: async () => queue[0] ?? null,
		wordPack: async (id) =>
			known.includes(id) ? { video, word: word(id) } : null,
		begin: async (row, sent) => {
			calls.push(`begin ${row.wordId} ${sent.deck} / ${sent.term}`);
			return true;
		},
		retry: async (row, maybe) => {
			calls.push(`retry ${idOf(row)} ${maybe}`);
		},
		packDraft: async () => draft,
		finish: async (row, _at, phrases) => {
			calls.push(
				`finish ${idOf(row)}${phrases ? ` ${phrases.peekKeys.join(",")} @ ${phrases.deck} [${phrases.wordIds.join(",")}]` : ""}`,
			);
			queue.shift();
		},
		drop: async (row) => {
			calls.push(`drop ${idOf(row)}`);
			queue.shift();
		},
	};
	const out: WordsOutbound = {
		push: vi.fn(async (name: string) => {
			calls.push(`push ${name}`);
			return push(name);
		}),
		remove: vi.fn(async (items: RemoveItem[]) => {
			calls.push(`remove ${items[0]?.term}`);
			return remove();
		}),
	};
	const written: Parameters<WordsSink["write"]>[0][] = [];
	const sink: WordsSink = {
		write: (pack) => {
			written.push(pack);
			return {
				name: `${pack.words[0]?.term ?? "phrases"}.wordspack`,
				bytes: new Uint8Array([1]),
			};
		},
	};
	return {
		written,
		queue,
		calls,
		out,
		drain: createOutboxDrain({ store, out, sink, now: () => 100 }),
	};
}

const add = (wordId: string): OutboxRow => ({
	kind: "add",
	wordId,
	readyAt: 0,
});
const rem = (wordId: string): OutboxRow => ({
	kind: "remove",
	wordId,
	item: { ...ITEM, term: wordId },
});

describe("createOutboxDrain", () => {
	it("add: begin с колодой и написанием до push, потом finish", async () => {
		const t = setup([add("run")]);
		expect(await t.drain.drain()).toEqual({ sent: 1 });
		expect(t.calls).toEqual([
			"begin run Канал › Видео / run",
			"push run.wordspack",
			"finish run",
		]);
	});

	it("remove: remove([item]) и finish", async () => {
		const t = setup([rem("run")]);
		expect(await t.drain.drain()).toEqual({ sent: 1 });
		expect(t.calls).toEqual(["remove run", "finish run"]);
	});

	it("порядок: add, add, remove уходят как лежат", async () => {
		const t = setup([add("a"), add("b"), rem("a")]);
		await t.drain.drain();
		expect(t.calls.filter((c) => /^(push|remove)/.test(c))).toEqual([
			"push a.wordspack",
			"push b.wordspack",
			"remove a",
		]);
	});

	it("связи нет: retry(false), остановка, запись остаётся, дальше не идём", async () => {
		const t = setup([add("a"), add("b")], () => fail("no-host"));
		expect(await t.drain.drain()).toEqual({ sent: 0, stopped: "no-host" });
		expect(t.calls).toContain("retry a false");
		expect(t.queue).toHaveLength(2);
		expect(t.out.push).toHaveBeenCalledTimes(1);
	});

	it("ответа нет (comm): retry(true) — пакет мог дойти", async () => {
		const t = setup([add("a")], () => fail("comm"));
		expect(await t.drain.drain()).toEqual({ sent: 0, stopped: "comm" });
		expect(t.calls).toContain("retry a true");
	});

	it("постоянный отказ: запись выброшена, дальше идёт следующая", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const t = setup([add("a"), add("b")], (name) =>
			name.startsWith("a") ? fail("bad-request") : ok(),
		);
		expect(await t.drain.drain()).toEqual({ sent: 1 });
		expect(t.calls).toContain("drop a");
		expect(t.calls).toContain("finish b");
		warn.mockRestore();
	});

	it("слова уже нет: drop без push", async () => {
		const t = setup([add("ghost")], ok, ok, []);
		expect(await t.drain.drain()).toEqual({ sent: 0 });
		expect(t.calls).toEqual(["drop ghost"]);
		expect(t.out.push).not.toHaveBeenCalled();
	});

	it("begin: запись снята отменой — push не идёт, дальше следующая", async () => {
		const queue: OutboxRow[] = [add("a"), rem("b")];
		const t = setup(queue);
		const drain = createOutboxDrain({
			store: {
				next: async () => queue[0] ?? null,
				wordPack: async (id) => ({ video, word: word(id) }),
				begin: async () => {
					queue.shift();
					return false;
				},
				retry: async () => {},
				packDraft: async () => null,
				finish: async () => {
					queue.shift();
				},
				drop: async () => {},
			},
			out: t.out,
			sink: { write: () => ({ name: "x", bytes: new Uint8Array() }) },
		});
		expect(await drain.drain()).toEqual({ sent: 1 });
		expect(t.out.push).not.toHaveBeenCalled();
		expect(t.calls).toEqual(["remove b"]);
	});

	it("писатель бросил — запись выброшена, проход не падает", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const queue: OutboxRow[] = [add("a")];
		const dropped: string[] = [];
		const drain = createOutboxDrain({
			store: {
				next: async () => queue[0] ?? null,
				wordPack: async (id) => ({ video, word: word(id) }),
				begin: async () => true,
				retry: async () => {},
				packDraft: async () => null,
				finish: async () => {},
				drop: async (row) => {
					dropped.push(idOf(row));
					queue.shift();
				},
			},
			out: { push: vi.fn(), remove: vi.fn() },
			sink: {
				write: () => {
					throw new Error("Нечего экспортировать");
				},
			},
		});
		expect(await drain.drain()).toEqual({ sent: 0 });
		expect(dropped).toEqual(["a"]);
		warn.mockRestore();
	});

	it("три drain() подряд без ожидания — не больше двух проходов", async () => {
		let release: () => void = () => {};
		const queue: OutboxRow[] = [add("a")];
		let nexts = 0;
		const drain = createOutboxDrain({
			store: {
				next: async () => {
					nexts++;
					if (nexts === 1) await new Promise<void>((r) => (release = r));
					return queue[0] ?? null;
				},
				wordPack: async (id) => ({ video, word: word(id) }),
				begin: async () => true,
				retry: async () => {},
				packDraft: async () => null,
				finish: async () => {
					queue.shift();
				},
				drop: async () => {},
			},
			out: { push: vi.fn(async () => ok()), remove: vi.fn(async () => ok()) },
			sink: { write: () => ({ name: "a.wordspack", bytes: new Uint8Array() }) },
		});
		const a = drain.drain();
		const b = drain.drain();
		const c = drain.drain();
		await vi.waitFor(() => expect(nexts).toBe(1));
		release();
		await Promise.all([a, b, c]);
		// Первый проход: next → add, next → пусто (2 вызова); второй проход: next → пусто (1).
		expect(nexts).toBe(3);
	});

	describe("pack (М4b)", () => {
		const pack = (): PackRow => ({
			kind: "pack",
			videoKey: "youtube:v",
			wordIds: ["run"],
			peekKeys: ["youtube:v:2"],
		});
		const draft: ExportDraft = {
			video,
			words: [word("run")],
			phrases: [
				{
					text: "They run.",
					startMs: 5,
					firstAt: 1,
					translation: "Они бегут.",
				},
			],
			peekKeys: ["youtube:v:2"],
			clips: { k: { bytes: new Uint8Array([9]), ext: "m4a" } },
		};

		it("push с клипами и фразами, finish с колодой «на слух», без begin", async () => {
			const t = setup([pack()], ok, ok, [], draft);
			expect(await t.drain.drain()).toEqual({ sent: 1 });
			expect(t.calls).toEqual([
				"push run.wordspack",
				"finish pack youtube:v:2 @ Канал › Видео · на слух [run]",
			]);
			const [written] = t.written;
			expect(written?.words).toEqual(draft.words);
			expect(written?.phrases).toEqual(draft.phrases);
			expect([...(written?.clips.keys() ?? [])]).toEqual(["k"]);
		});

		it("черновик пуст: drop без push, дальше идёт следующая запись", async () => {
			const t = setup([pack(), add("a")], ok, ok, ["a"], null);
			expect(await t.drain.drain()).toEqual({ sent: 1 });
			expect(t.calls).toEqual([
				"drop pack",
				"begin a Канал › Видео / a",
				"push a.wordspack",
				"finish a",
			]);
		});

		it("связи нет: проход стоит, запись остаётся", async () => {
			const t = setup([pack()], () => fail("no-host"), ok, [], draft);
			expect(await t.drain.drain()).toEqual({ sent: 0, stopped: "no-host" });
			expect(t.queue).toHaveLength(1);
			expect(t.calls).not.toContain("drop pack");
		});

		it("постоянный отказ: drop, следующая уходит", async () => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			const t = setup(
				[pack(), rem("x")],
				() => fail("bad-request"),
				ok,
				[],
				draft,
			);
			expect(await t.drain.drain()).toEqual({ sent: 1 });
			expect(t.calls).toContain("drop pack");
			expect(t.calls).toContain("finish x");
			warn.mockRestore();
		});

		it("пакет несёт пару (Я7a): learning: de → de, без поля — en", async () => {
			const german = setup(
				[{ ...pack(), learning: "de", lang: "en" }],
				ok,
				ok,
				[],
				draft,
			);
			await german.drain.drain();
			expect(german.written[0]).toMatchObject({
				learningCode: "de",
				nativeCode: "en",
			});
			const old = setup([pack()], ok, ok, [], draft);
			await old.drain.drain();
			expect(old.written[0]).toMatchObject({
				learningCode: "en",
				nativeCode: "ru",
			});
		});

		it("порядок: add, pack, remove", async () => {
			const t = setup([add("a"), pack(), rem("a")], ok, ok, ["a"], draft);
			await t.drain.drain();
			expect(t.calls.filter((c) => /^(push|remove)/.test(c))).toEqual([
				"push a.wordspack",
				"push run.wordspack",
				"remove a",
			]);
		});
	});
});
