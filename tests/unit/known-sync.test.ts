import { describe, expect, it, vi } from "vitest";
import {
	type KnownByLang,
	type KnownPack,
	type KnownSummary,
	type KnownTerms,
	type PresentByLang,
	SYNC_VERSION,
} from "../../src/core/known";
import {
	type BridgeLink,
	createKnownSync,
	linkOf,
	MAX_RESTARTS,
	presentByLang,
	presentTerms,
	readSnapshot,
} from "../../src/core/known-sync";
import type { LangCode } from "../../src/core/languages";
import type {
	BridgeResult,
	SnapshotPage,
	WordsBridge,
} from "../../src/core/ports";

const AT1 = "2026-11-04T10:00:00Z";
const AT2 = "2026-11-04T11:00:00Z";
const PACK: KnownPack = {
	profiles: [{ id: "p", learningCode: "en", nativeCode: "ru" }],
	decks: [],
	entries: [{ profileID: "p", term: "run" }],
};
const fail = (code: string, error = "ошибка"): BridgeResult<never> => ({
	ok: false,
	code,
	error,
});

function setup(
	over: {
		hello?: () => Promise<BridgeResult<{ changedAt: string }>>;
		snapshot?: () => Promise<BridgeResult<KnownPack & { changedAt: string }>>;
		summary?: KnownSummary;
		apply?: () => Promise<void>;
		onHello?: () => void;
		/** Изучаемые языки (Я7b); нет — английский. */
		learnings?: () => LangCode[];
	} = {},
) {
	const hello = vi.fn(
		over.hello ??
			(async () => ({ ok: true as const, value: { changedAt: AT2 } })),
	);
	const snapshot = vi.fn(
		over.snapshot ??
			(async () => ({
				ok: true as const,
				value: { ...PACK, changedAt: AT2 },
			})),
	);
	const bridge = {
		hello: hello as unknown as WordsBridge["hello"],
		snapshot,
	} satisfies WordsBridge;
	// Прежние проверки — про английский профиль: `applied` и `present` — его часть; всё — в `byLang`.
	const applied: { terms: KnownTerms; changedAt: string }[] = [];
	const present: ReadonlySet<string>[] = [];
	const byLang: { terms: KnownByLang; present: PresentByLang }[] = [];
	const links: BridgeLink[] = [];
	const sync = createKnownSync({
		bridge,
		summary: async () => over.summary,
		apply: async (terms, changedAt, terms2) => {
			await over.apply?.();
			applied.push({
				terms: terms.en ?? { words: [], expressions: [] },
				changedAt,
			});
			present.push(terms2.en ?? new Set());
			byLang.push({ terms, present: terms2 });
		},
		setLink: async (link) => void links.push(link),
		...(over.onHello && { onHello: over.onHello }),
		...(over.learnings && { learnings: over.learnings }),
	});
	return { sync: sync.sync, hello, snapshot, applied, links, present, byLang };
}

const summary = (
	changedAt?: string,
	syncVersion = SYNC_VERSION,
): KnownSummary => ({
	words: 1,
	expressions: 0,
	file: "Words",
	at: 1,
	...(changedAt && { changedAt, syncVersion }),
});

describe("createKnownSync", () => {
	// Я7b: профили изучаемых языков.
	const TWO: KnownPack = {
		profiles: [
			{ id: "p", learningCode: "en", nativeCode: "ru" },
			{ id: "q", learningCode: "de", nativeCode: "ru" },
		],
		decks: [],
		entries: [
			{ profileID: "p", term: "run" },
			{ profileID: "q", term: "die Zeile" },
			{ profileID: "q", term: "Was ist das?", kind: "phrase" },
		],
	};
	const two = async () => ({
		ok: true as const,
		value: { ...TWO, changedAt: AT2 },
	});

	it("изучаемые en и de (Я7b) — слова и написания обоих профилей", async () => {
		const t = setup({ snapshot: two, learnings: () => ["en", "de"] });
		expect(await t.sync()).toEqual({ link: "linked" });
		expect(t.byLang[0]?.terms).toEqual({
			en: { words: ["run"], expressions: [] },
			de: { words: ["Zeile"], expressions: [] },
		});
		expect(
			Object.fromEntries(
				Object.entries(t.byLang[0]?.present ?? {}).map(([k, v]) => [
					k,
					[...(v ?? [])],
				]),
			),
		).toEqual({ en: ["run"], de: ["die zeile", "was ist das?"] });
	});

	it("профиля de нет (Я7b) — связь есть, ошибки нет, немецкого нет", async () => {
		const t = setup({ learnings: () => ["de", "en"] });
		expect(await t.sync()).toEqual({ link: "linked" });
		expect(Object.keys(t.byLang[0]?.terms ?? {})).toEqual(["en"]);
		expect(Object.keys(t.byLang[0]?.present ?? {})).toEqual(["en"]);
	});

	it("профиля нет ни у одного изучаемого — no-profile", async () => {
		const t = setup({ learnings: () => ["de"] });
		expect(await t.sync()).toMatchObject({ link: "error", code: "no-profile" });
		expect(t.applied).toEqual([]);
	});

	it("изучаемые сменились — snapshot заново; те же в другом порядке — нет", async () => {
		const known = { ...summary(AT2), learnings: ["en", "de"] as LangCode[] };
		const same = setup({ summary: known, learnings: () => ["de", "en"] });
		await same.sync();
		expect(same.snapshot).not.toHaveBeenCalled();
		const changed = setup({ summary: known, learnings: () => ["en"] });
		await changed.sync();
		expect(changed.snapshot).toHaveBeenCalledTimes(1);
		const fromOld = setup({
			summary: summary(AT2),
			learnings: () => ["en", "de"],
		});
		await fromOld.sync();
		expect(fromOld.snapshot).toHaveBeenCalledTimes(1);
	});

	it("presentByLang — только языки с профилем этой пары", () => {
		const present = presentByLang(TWO, ["en", "de", "fr"]);
		expect(Object.keys(present)).toEqual(["en", "de"]);
		expect(Object.keys(presentByLang(TWO, ["de"], "en"))).toEqual([]);
	});

	it("нет посредника или права — absent, snapshot не звали", async () => {
		for (const code of ["no-host", "forbidden"]) {
			const t = setup({ hello: async () => fail(code) });
			expect(await t.sync()).toEqual({ link: "absent" });
			expect(t.snapshot).not.toHaveBeenCalled();
			expect(t.applied).toEqual([]);
		}
	});
	it("Words не запускали — no-library", async () => {
		const t = setup({ hello: async () => fail("no-library") });
		expect(await t.sync()).toEqual({ link: "no-library" });
		expect(t.links).toEqual([{ link: "no-library" }]);
	});
	it("features из hello — в состоянии связи: по ним фон шлёт ключи (27i-c)", async () => {
		const t = setup({
			summary: summary(AT2),
			hello: async () => ({
				ok: true,
				value: {
					changedAt: AT2,
					features: ["ai", "keys"],
					keysChangedAt: 7,
				},
			}),
		});
		expect(await t.sync()).toEqual({
			link: "linked",
			features: ["ai", "keys"],
			keysChangedAt: 7,
		});
	});
	it("changedAt тот же — snapshot не нужен", async () => {
		const t = setup({ summary: summary(AT2) });
		expect(await t.sync()).toEqual({ link: "linked" });
		expect(t.snapshot).not.toHaveBeenCalled();
		expect(t.applied).toEqual([]);
	});
	it("changedAt тот же, но сводка старой версии сверки — snapshot берём заново", async () => {
		const t = setup({ summary: { ...summary(AT2), syncVersion: undefined } });
		await t.sync();
		expect(t.snapshot).toHaveBeenCalledTimes(1);
		expect(t.applied).toHaveLength(1);
	});
	it("apply получает все написания профиля en→ru в нижнем регистре", async () => {
		const t = setup();
		await t.sync();
		expect([...(t.present[0] ?? [])]).toEqual(["run"]);
		expect(
			presentTerms({
				profiles: [
					{ id: "p", learningCode: "en", nativeCode: "ru" },
					{ id: "q", learningCode: "de", nativeCode: "ru" },
				],
				decks: [],
				entries: [
					{ profileID: "p", term: " Give Up " },
					{ profileID: "p", term: "What a day", kind: "phrase" },
					{ profileID: "q", term: "Haus" },
				],
			}),
		).toEqual(new Set(["give up", "what a day"]));
	});
	it("changedAt другой — snapshot, apply, changedAt берётся из snapshot", async () => {
		const t = setup({
			summary: summary(AT1),
			hello: async () => ({ ok: true, value: { changedAt: `${AT1}x` } }),
		});
		expect(await t.sync()).toEqual({ link: "linked" });
		expect(t.applied).toEqual([
			{ terms: { words: ["run"], expressions: [] }, changedAt: AT2 },
		]);
	});
	it("сводки нет — snapshot звали", async () => {
		const t = setup();
		await t.sync();
		expect(t.snapshot).toHaveBeenCalledTimes(1);
	});
	it("сводка от файла (без changedAt) — откат на мост: snapshot звали", async () => {
		const t = setup({ summary: summary() });
		await t.sync();
		expect(t.applied).toHaveLength(1);
	});
	it("snapshot отказал (too-big) — error, список не трогали", async () => {
		const t = setup({
			snapshot: async () => fail("too-big", "слишком велика"),
		});
		expect(await t.sync()).toEqual({
			link: "error",
			code: "too-big",
			error: "слишком велика",
		});
		expect(t.applied).toEqual([]);
	});
	it("нет профиля en→ru — error no-profile, список не трогали", async () => {
		const t = setup({
			snapshot: async () => ({
				ok: true,
				value: {
					...PACK,
					profiles: [{ id: "p", learningCode: "en", nativeCode: "de" }],
					changedAt: AT2,
				},
			}),
		});
		expect(await t.sync()).toMatchObject({ link: "error", code: "no-profile" });
		expect(t.applied).toEqual([]);
	});
	it("onHello — после удачного hello, даже если слова потом не прочитались (М10)", async () => {
		const heard: string[] = [];
		const t = setup({
			onHello: () => void heard.push("hello"),
			snapshot: async () => fail("too-big"),
		});
		expect(await t.sync()).toMatchObject({ link: "error" });
		expect(heard).toEqual(["hello"]);
		const absent = setup({
			onHello: () => void heard.push("absent"),
			hello: async () => fail("no-host"),
		});
		await absent.sync();
		expect(heard).toEqual(["hello"]);
	});
	it("пустая библиотека — apply с пустыми списками", async () => {
		const t = setup({
			snapshot: async () => ({
				ok: true,
				value: { ...PACK, entries: [], changedAt: AT2 },
			}),
		});
		expect(await t.sync()).toEqual({ link: "linked" });
		expect(t.applied[0]?.terms).toEqual({ words: [], expressions: [] });
	});
	it("apply упал — error unknown, sync не бросает", async () => {
		const t = setup({
			apply: async () => {
				throw new Error("БД закрыта");
			},
		});
		expect(await t.sync()).toMatchObject({ link: "error", code: "unknown" });
	});
	it("просьбы во время прохода сливаются в один следующий", async () => {
		const gate: { open: () => void } = { open: () => undefined };
		let first = true;
		const t = setup({
			hello: async () => {
				if (first) {
					first = false;
					await new Promise<void>((r) => (gate.open = r));
				}
				return { ok: true, value: { changedAt: AT2 } };
			},
		});
		const a = t.sync();
		const b = t.sync();
		const c = t.sync();
		await vi.waitFor(() => expect(t.hello).toHaveBeenCalledTimes(1));
		gate.open();
		await Promise.all([a, b, c]);
		expect(t.hello).toHaveBeenCalledTimes(2);
	});
});

describe("linkOf", () => {
	it("коды", () => {
		expect(linkOf("no-host", "x")).toEqual({ link: "absent" });
		expect(linkOf("forbidden", "x")).toEqual({ link: "absent" });
		expect(linkOf("no-library", "x")).toEqual({ link: "no-library" });
		for (const code of [
			"too-big",
			"comm",
			"exited",
			"bad-reply",
			"version",
			"io",
		])
			expect(linkOf(code, "текст")).toEqual({
				link: "error",
				code,
				error: "текст",
			});
	});
});

describe("readSnapshot: страницы (М8)", () => {
	const entry = (term: string) => ({ profileID: "p", term });
	/** Мост, у которого `snapshot` отвечает страницами из `pages` по `cursor`. */
	const paged = (pages: Record<string, SnapshotPage | BridgeResult<never>>) => {
		const cursors: (string | undefined)[] = [];
		const bridge: WordsBridge = {
			hello: async () => fail("unused"),
			snapshot: async (cursor) => {
				cursors.push(cursor);
				const page = pages[cursor ?? "first"];
				if (!page) return fail("bad-request");
				return "ok" in page ? page : { ok: true, value: page };
			},
		};
		return { bridge, cursors };
	};
	const page = (
		terms: string[],
		next?: string,
		changedAt = AT1,
	): SnapshotPage => ({
		...PACK,
		entries: terms.map(entry),
		changedAt,
		...(next && { next }),
	});

	it("Words без страниц — один запрос, пакет как есть", async () => {
		const { bridge, cursors } = paged({ first: page(["run", "go"]) });
		const r = await readSnapshot(bridge);
		expect(r).toEqual({ ok: true, value: page(["run", "go"]) });
		expect(cursors).toEqual([undefined]);
	});

	it("три страницы склеены по next, профили с первой", async () => {
		const { bridge, cursors } = paged({
			first: page(["a"], "1"),
			"1": page(["b"], "2"),
			"2": page(["c"]),
		});
		const r = await readSnapshot(bridge);
		expect(r.ok && r.value.entries.map((e) => e.term)).toEqual(["a", "b", "c"]);
		expect(r.ok && "next" in r.value).toBe(false);
		expect(cursors).toEqual([undefined, "1", "2"]);
	});

	it("changedAt сменился посреди обхода — начинаем сначала", async () => {
		let round = 0;
		const bridge: WordsBridge = {
			hello: async () => fail("unused"),
			snapshot: async (cursor) => {
				if (cursor === undefined) round++;
				const at = round === 1 ? AT1 : AT2;
				// В первом проходе вторая страница уже новой библиотеки.
				const pageAt = round === 1 && cursor === "1" ? AT2 : at;
				return {
					ok: true,
					value: cursor ? page(["b"], undefined, pageAt) : page(["a"], "1", at),
				};
			},
		};
		const r = await readSnapshot(bridge);
		expect(round).toBe(2);
		expect(r).toMatchObject({ ok: true, value: { changedAt: AT2 } });
		expect(r.ok && r.value.entries.map((e) => e.term)).toEqual(["a", "b"]);
	});

	it("библиотека меняется всё время — busy после повторов", async () => {
		let n = 0;
		const bridge: WordsBridge = {
			hello: async () => fail("unused"),
			snapshot: async (cursor) => ({
				ok: true,
				value: cursor
					? page(["b"], undefined, `x${n}`)
					: page(["a"], "1", `y${++n}`),
			}),
		};
		expect(await readSnapshot(bridge)).toMatchObject({
			ok: false,
			code: "busy",
		});
		expect(n).toBe(MAX_RESTARTS + 1);
	});

	it("ошибка на странице и повтор cursor — ошибка, а не зацикливание", async () => {
		expect(
			await readSnapshot(
				paged({ first: page(["a"], "1"), "1": fail("bad-request") }).bridge,
			),
		).toMatchObject({ ok: false, code: "bad-request" });
		expect(
			await readSnapshot(
				paged({ first: page(["a"], "1"), "1": page(["b"], "1") }).bridge,
			),
		).toMatchObject({ ok: false, code: "bad-reply" });
	});

	it("сверка берёт все страницы: слово со второй страницы известно", async () => {
		const { bridge } = paged({
			first: page(["run"], "1", AT2),
			"1": page(["curmudgeon"], undefined, AT2),
		});
		const applied: KnownTerms[] = [];
		const sync = createKnownSync({
			bridge: {
				...bridge,
				hello: async () => ({
					ok: true,
					value: { bridge: "2", words: "2", libraryID: "l", changedAt: AT2 },
				}),
			},
			summary: async () => undefined,
			apply: async (terms) => void applied.push(terms.en as KnownTerms),
			setLink: async () => undefined,
		});
		expect(await sync.sync()).toEqual({ link: "linked" });
		expect(applied[0]?.words).toEqual(["run", "curmudgeon"]);
	});
});
