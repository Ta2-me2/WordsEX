import { describe, expect, it, vi } from "vitest";
import {
	type KnownPack,
	type KnownSummary,
	type KnownTerms,
	SYNC_VERSION,
} from "../../src/core/known";
import {
	type BridgeLink,
	createKnownSync,
	linkOf,
	presentTerms,
} from "../../src/core/known-sync";
import type { BridgeResult, WordsBridge } from "../../src/core/ports";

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
	const applied: { terms: KnownTerms; changedAt: string }[] = [];
	const present: ReadonlySet<string>[] = [];
	const links: BridgeLink[] = [];
	const sync = createKnownSync({
		bridge,
		summary: async () => over.summary,
		apply: async (terms, changedAt, terms2) => {
			await over.apply?.();
			applied.push({ terms, changedAt });
			present.push(terms2);
		},
		setLink: async (link) => void links.push(link),
	});
	return { sync: sync.sync, hello, snapshot, applied, links, present };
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
				value: { changedAt: AT2, features: ["ai", "keys"] },
			}),
		});
		expect(await t.sync()).toEqual({
			link: "linked",
			features: ["ai", "keys"],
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
