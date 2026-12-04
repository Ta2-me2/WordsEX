import { type ChildProcess, spawn } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { afterEach, expect, it } from "vitest";
import { bytesToBase64 } from "../../src/adapters/words/native-bridge";
import { createWordspackSink } from "../../src/adapters/words/wordspack-writer";
import { type KnownPack, knownTerms } from "../../src/core/known";
import { createFrameReader, encodeFrame } from "../../tools/fake-bridge/frame";
import { syntheticSnapshot } from "../../tools/fake-bridge/snapshot";

const HOST = "tools/fake-bridge/host.ts";
const live: ChildProcess[] = [];
afterEach(() => {
	for (const p of live.splice(0)) p.kill();
});

const tmp = () => mkdtempSync(join(tmpdir(), "fake-bridge-"));

/** Запускает посредника; `ask` шлёт один кадр и ждёт один ответ. */
function start(dataDir: string) {
	const child = spawn(process.execPath, [HOST, dataDir]);
	live.push(child);
	const waiting: ((value: Record<string, unknown>) => void)[] = [];
	child.stdout.on(
		"data",
		createFrameReader((m) => waiting.shift()?.(m as Record<string, unknown>)),
	);
	const exited = new Promise<number | null>((r) => child.on("exit", r));
	return {
		child,
		exited,
		ask: (message: unknown) =>
			new Promise<Record<string, unknown>>((resolve) => {
				waiting.push(resolve);
				child.stdin.write(encodeFrame(message));
			}),
	};
}

const packBase64 = () =>
	bytesToBase64(
		createWordspackSink({ version: "0.0.0" }).write({
			video: {
				platform: "youtube",
				videoId: "x",
				title: "T",
				channel: "C",
				durationMs: 0,
			},
			words: [
				{
					id: "1",
					videoKey: "k",
					learning: "en",
					cueId: "1",
					startMs: 0,
					endMs: 1,
					term: "bamboozle",
					lemmas: ["bamboozle"],
					meaning: "одурачить",
					generalMeanings: [],
					example: "",
					createdAt: 0,
				},
			],
			phrases: [],
			clips: new Map(),
		}).bytes,
	);

it("кадры: по одному байту и два сообщения одним куском", () => {
	const got: unknown[] = [];
	const read = createFrameReader((m) => got.push(m));
	for (const byte of encodeFrame({ a: "ж" })) read(Buffer.from([byte]));
	read(Buffer.concat([encodeFrame(1), encodeFrame(2)]));
	expect(got).toEqual([{ a: "ж" }, 1, 2]);
});

it("hello: без snapshot.json — no-library, с ним — changedAt из файла", async () => {
	const dir = tmp();
	const host = start(dir);
	expect(await host.ask({ v: 1, id: "1", op: "hello" })).toMatchObject({
		id: "1",
		ok: false,
		code: "no-library",
	});
	writeFileSync(
		join(dir, "snapshot.json"),
		JSON.stringify(syntheticSnapshot(10, "2026-01-02T03:04:05Z")),
	);
	expect(await host.ask({ v: 1, id: "2", op: "hello" })).toMatchObject({
		id: "2",
		ok: true,
		value: { changedAt: "2026-01-02T03:04:05Z" },
	});
});

it("snapshot: форма подходит knownTerms, лишний профиль, «на слух» и фразы отсеяны", async () => {
	const dir = tmp();
	writeFileSync(
		join(dir, "snapshot.json"),
		JSON.stringify(syntheticSnapshot(100)),
	);
	const reply = await start(dir).ask({ v: 1, id: "1", op: "snapshot" });
	const terms = knownTerms(reply.value as KnownPack);
	// 100 записей: «на слух» — 0 и 50 (0 ещё и фраза), выражения — каждая 10-я без этих двух.
	expect(terms.words.length + terms.expressions.length).toBe(98);
	expect(terms.expressions.length).toBe(8);
	expect(terms.words).not.toContain("word0");
	expect(terms.words).not.toContain("word50");
});

it("push: пакет ложится в Inbox атомарно; не zip, версия и операция отвергаются", async () => {
	const dir = tmp();
	const host = start(dir);
	const ok = await host.ask({
		v: 1,
		id: "1",
		op: "push",
		name: "T",
		pack: packBase64(),
	});
	expect(ok).toMatchObject({ ok: true });
	const files = readdirSync(join(dir, "Inbox"));
	expect(files).toHaveLength(1);
	expect(files[0]).toMatch(/^\d{13}-[0-9a-f-]{36}\.wordspack$/);
	expect(
		unzipSync(new Uint8Array(readFileSync(join(dir, "Inbox", files[0] ?? "")))),
	).toHaveProperty("words.json");

	const bad = await host.ask({
		v: 1,
		id: "2",
		op: "push",
		name: "T",
		pack: Buffer.from("not zip").toString("base64"),
	});
	expect(bad).toMatchObject({ ok: false, code: "bad-request" });
	expect(readdirSync(join(dir, "Inbox"))).toHaveLength(1);
	expect(await host.ask({ v: 2, id: "3", op: "hello" })).toMatchObject({
		code: "version",
	});
	expect(await host.ask({ v: 1, id: "4", op: "nope" })).toMatchObject({
		code: "bad-request",
	});
});

const REMOVE = {
	learningCode: "en",
	nativeCode: "ru",
	deck: "Сериал › S01E01",
	term: "run",
};

it("remove: файл .wordsremove в Inbox с телом по контракту, имя — время и uuid", async () => {
	const dir = tmp();
	const host = start(dir);
	const ok = await host.ask({ v: 1, id: "1", op: "remove", items: [REMOVE] });
	expect(ok).toMatchObject({ ok: true });
	const files = readdirSync(join(dir, "Inbox"));
	expect(files).toHaveLength(1);
	expect(files[0]).toMatch(/^\d{13}-[0-9a-f-]{36}\.wordsremove$/);
	expect(
		JSON.parse(readFileSync(join(dir, "Inbox", files[0] ?? ""), "utf8")),
	).toEqual({ v: 1, items: [REMOVE] });
});

it("remove: пустой список, 201 запись, нет поля, не строка — bad-request, Inbox пуст", async () => {
	const dir = tmp();
	const host = start(dir);
	const bad: unknown[] = [
		[],
		Array.from({ length: 201 }, () => REMOVE),
		[{ ...REMOVE, term: undefined }],
		[{ ...REMOVE, deck: "" }],
		[{ ...REMOVE, learningCode: 1 }],
		"x",
	];
	for (const items of bad)
		expect(
			await host.ask({ v: 1, id: "1", op: "remove", items }),
		).toMatchObject({ ok: false, code: "bad-request" });
	expect(existsSync(join(dir, "Inbox"))).toBe(false);
});

const DAY = {
	learningCode: "en",
	nativeCode: "ru",
	day: "2026-12-02",
	seconds: 90.5,
};

it("time.put (М10): файл .wordstime в Inbox, как его читает Words", async () => {
	const dir = tmp();
	const host = start(dir);
	const ok = await host.ask({
		v: 1,
		id: "1",
		op: "time.put",
		device: "chrome-1",
		items: [DAY],
	});
	expect(ok).toMatchObject({ ok: true });
	const files = readdirSync(join(dir, "Inbox"));
	expect(files).toHaveLength(1);
	expect(files[0]).toMatch(/^\d{13}-[0-9a-f-]{36}\.wordstime$/);
	expect((ok.value as { queued: string }).queued).toBe(files[0]);
	expect(
		JSON.parse(readFileSync(join(dir, "Inbox", files[0] ?? ""), "utf8")),
	).toEqual({ v: 1, device: "chrome-1", items: [DAY] });
});

it("time.put: не по контракту — bad-request, Inbox пуст", async () => {
	const dir = tmp();
	const host = start(dir);
	const bad: [unknown, unknown][] = [
		["", [DAY]],
		[1, [DAY]],
		["x".repeat(65), [DAY]],
		["d", []],
		["d", Array.from({ length: 401 }, () => DAY)],
		["d", [{ ...DAY, day: "2026-02-30" }]],
		["d", [{ ...DAY, day: "2026-2-2" }]],
		["d", [{ ...DAY, seconds: -1 }]],
		["d", [{ ...DAY, seconds: 86_401 }]],
		["d", [{ ...DAY, seconds: "1" }]],
		["d", [{ ...DAY, nativeCode: "" }]],
		["d", "x"],
	];
	for (const [device, items] of bad)
		expect(
			await host.ask({ v: 1, id: "1", op: "time.put", device, items }),
		).toMatchObject({ ok: false, code: "bad-request" });
	expect(existsSync(join(dir, "Inbox"))).toBe(false);
});

it("connect: три запроса в одном процессе, выход по закрытию stdin", async () => {
	const dir = tmp();
	writeFileSync(
		join(dir, "snapshot.json"),
		JSON.stringify(syntheticSnapshot(5)),
	);
	const host = start(dir);
	for (const id of ["1", "2", "3"])
		expect(await host.ask({ v: 1, id, op: "hello" })).toMatchObject({
			id,
			ok: true,
		});
	host.child.stdin.end();
	expect(await host.exited).toBe(0);
	expect(existsSync(join(dir, "log.jsonl"))).toBe(true);
});

it("размер snapshot на 5000 записей", () => {
	const size = JSON.stringify(syntheticSnapshot(5000)).length;
	console.info(`snapshot на 5000 записей: ${size} байт`);
	expect(size).toBeGreaterThan(0);
});

// Ключи из расширения (27i-c, BRIDGE.md «Ключи из расширения»).
const KEY = {
	provider: "anthropic",
	address: "https://api.anthropic.com",
	key: "sk-ant-secret-1",
};

it("hello: features из features.json — как у Words 2.0", async () => {
	const dir = tmp();
	writeFileSync(
		join(dir, "snapshot.json"),
		JSON.stringify(syntheticSnapshot(1)),
	);
	writeFileSync(join(dir, "features.json"), JSON.stringify(["ai", "keys"]));
	const host = start(dir);
	expect(await host.ask({ v: 1, id: "1", op: "hello" })).toMatchObject({
		ok: true,
		value: { features: ["ai", "keys"] },
	});
});

it("keys.put: saved по числу записей; ключ не попадает в журнал", async () => {
	const dir = tmp();
	const host = start(dir);
	const custom = {
		provider: "openai",
		address: "http://localhost:11434/v1",
		model: "m",
		key: "k2",
	};
	expect(
		await host.ask({ v: 1, id: "1", op: "keys.put", items: [KEY, custom] }),
	).toMatchObject({ ok: true, value: { saved: 2 } });
	expect(JSON.parse(readFileSync(join(dir, "keys.json"), "utf8"))).toEqual([
		KEY,
		custom,
	]);
	expect(readFileSync(join(dir, "log.jsonl"), "utf8")).not.toContain(
		"sk-ant-secret",
	);
});

it("keys.put: http не на этом Mac, пустой ключ, пробелы, чужой провайдер, 11 записей — bad-request", async () => {
	const dir = tmp();
	const host = start(dir);
	const bad: unknown[] = [
		[],
		[{ ...KEY, address: "http://example.com/v1" }],
		[{ ...KEY, key: "" }],
		[{ ...KEY, key: " k " }],
		[{ ...KEY, provider: "mistral" }],
		[{ ...KEY, model: "" }],
		[{ ...KEY, changedAt: -1 }],
		[{ ...KEY, changedAt: "1" }],
		[{ ...KEY, key: "a\nb" }],
		[{ ...KEY, removed: true, changedAt: 1 }],
		[{ ...KEY, key: undefined, removed: true }],
		Array.from({ length: 11 }, () => KEY),
		"x",
	];
	for (const items of bad)
		expect(
			await host.ask({ v: 1, id: "1", op: "keys.put", items }),
		).toMatchObject({ ok: false, code: "bad-request" });
	expect(existsSync(join(dir, "keys.json"))).toBe(false);
});

it("snapshot страницами (page-size.json): next, конец без next, плохой cursor — bad-request", async () => {
	const dir = tmp();
	writeFileSync(
		join(dir, "snapshot.json"),
		JSON.stringify(syntheticSnapshot(5)),
	);
	writeFileSync(join(dir, "page-size.json"), "2");
	const host = start(dir);
	const terms = async (cursor?: string) => {
		const r = await host.ask({
			v: 1,
			id: "s",
			op: "snapshot",
			...(cursor && { cursor }),
		});
		const value = r.value as { entries: { term: string }[]; next?: string };
		return { terms: value.entries.map((e) => e.term), next: value.next };
	};
	expect(await terms()).toEqual({
		terms: ["word0 phrase0", "word1"],
		next: "2",
	});
	expect(await terms("2")).toEqual({ terms: ["word2", "word3"], next: "4" });
	expect(await terms("4")).toEqual({ terms: ["word4"], next: undefined });
	for (const cursor of ["5", "x", "-1"])
		expect(
			await host.ask({ v: 1, id: "b", op: "snapshot", cursor }),
		).toMatchObject({
			ok: false,
			code: "bad-request",
		});
});

// М9: ключи в обе стороны — по правилам Words (`APIKeySync.swift`).
it("keys.get: выключено — keys-off; включено — keysChangedAt в hello, отдаётся только новее", async () => {
	const dir = tmp();
	writeFileSync(
		join(dir, "snapshot.json"),
		JSON.stringify(syntheticSnapshot(1)),
	);
	const features = (list: string[]) =>
		writeFileSync(join(dir, "features.json"), JSON.stringify(list));
	features(["keys"]);
	const host = start(dir);
	const ask = (op: string, extra: object = {}) =>
		host.ask({ v: 1, id: "1", op, ...extra });
	const record = { ...KEY, changedAt: 1000 };
	expect(await ask("keys.put", { items: [record] })).toMatchObject({
		value: { saved: 1 },
	});
	expect(await ask("keys.get")).toMatchObject({ ok: false, code: "keys-off" });
	expect((await ask("hello")).value).not.toHaveProperty("keysChangedAt");

	features(["keys", "keys-get"]);
	expect(await ask("hello")).toMatchObject({ value: { keysChangedAt: 1000 } });
	expect(await ask("keys.get")).toMatchObject({
		value: { items: [record], keysChangedAt: 1000 },
	});
	const known = [{ ...KEY, key: undefined, changedAt: 1000 }];
	expect(await ask("keys.get", { known })).toMatchObject({
		value: { items: [] },
	});
	expect(await ask("keys.get", { known: "x" })).toMatchObject({
		code: "bad-request",
	});
	expect(readFileSync(join(dir, "log.jsonl"), "utf8")).not.toContain(
		"sk-ant-secret",
	);
});

it("keys.put: старее и с неизвестным временем не затирает; удаление — только при keys-get", async () => {
	const dir = tmp();
	const host = start(dir);
	const put = async (item: object) =>
		(
			(await host.ask({ v: 1, id: "1", op: "keys.put", items: [item] }))
				.value as { saved: number }
		).saved;
	const gone = { ...KEY, key: undefined, removed: true, changedAt: 3000 };
	expect(await put({ ...KEY, changedAt: 2000 })).toBe(1);
	expect(await put({ ...KEY, changedAt: 2000 })).toBe(0);
	expect(await put({ ...KEY, changedAt: 0 })).toBe(0);
	expect(await put(gone)).toBe(0);
	writeFileSync(join(dir, "features.json"), '["keys-get"]');
	expect(await put(gone)).toBe(1);
	expect(await put({ ...KEY, changedAt: 2500 })).toBe(0);
	expect(
		JSON.parse(readFileSync(join(dir, "words-keys.json"), "utf8")),
	).toEqual([
		{
			provider: KEY.provider,
			address: KEY.address,
			removed: true,
			changedAt: 3000,
		},
	]);
});
