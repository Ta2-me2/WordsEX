import { describe, expect, it } from "vitest";
import {
	type BridgeRequest,
	bridgeRequest,
	bytesToBase64,
	callBridge,
	createNativeBridge,
	createNativeKeys,
	createNativeOutbound,
	createNativeTime,
	type PortLike,
	parseReply,
	portTransport,
	sendTransport,
	transportCode,
} from "../../src/adapters/words/native-bridge";

it("bridgeRequest: версия, id, операция и поля", () => {
	expect(bridgeRequest("push", { name: "x" }, () => "id1")).toEqual({
		v: 1,
		id: "id1",
		op: "push",
		name: "x",
	});
});

it("parseReply: удачный ответ, ошибка с кодом и без, чужой id, версия, мусор", () => {
	expect(parseReply({ v: 1, id: "a", ok: true, value: { n: 1 } }, "a")).toEqual(
		{
			ok: true,
			value: { n: 1 },
		},
	);
	expect(
		parseReply({ v: 1, id: "a", ok: false, error: "нет", code: "io" }, "a"),
	).toEqual({ ok: false, error: "нет", code: "io" });
	expect(
		parseReply({ v: 1, id: "a", ok: false, error: "нет" }, "a"),
	).toMatchObject({ ok: false, code: "unknown" });
	expect(parseReply({ v: 1, id: "b", ok: true }, "a")).toMatchObject({
		code: "bad-reply",
	});
	expect(parseReply({ v: 2, id: "a", ok: true }, "a")).toMatchObject({
		code: "version",
	});
	expect(parseReply(null, "a")).toMatchObject({ code: "bad-reply" });
	expect(parseReply("text", "a")).toMatchObject({ code: "bad-reply" });
});

it("transportCode: настоящие тексты Chrome", () => {
	expect(transportCode("Specified native messaging host not found.")).toBe(
		"no-host",
	);
	expect(
		transportCode(
			"Access to the specified native messaging host is forbidden.",
		),
	).toBe("forbidden");
	expect(transportCode("Native host has exited.")).toBe("exited");
	expect(
		transportCode("Error when communicating with the native messaging host."),
	).toBe("comm");
	expect(transportCode("что-то другое")).toBe("unknown");
});

function fakePort() {
	const messages: ((m: unknown) => void)[] = [];
	const disconnects: (() => void)[] = [];
	const posted: BridgeRequest[] = [];
	const port: PortLike = {
		postMessage: (m) => void posted.push(m as BridgeRequest),
		disconnect: () => undefined,
		onMessage: { addListener: (cb) => void messages.push(cb) },
		onDisconnect: { addListener: (cb) => void disconnects.push(cb) },
	};
	return {
		port,
		posted,
		reply: (m: unknown) => messages.forEach((cb) => void cb(m)),
		drop: () => disconnects.forEach((cb) => void cb()),
	};
}

const req = (id: string): BridgeRequest => ({ v: 1, id, op: "hello" });

it("portTransport: два запроса, ответы вперемешку — каждый получил свой; порт один", async () => {
	const fake = fakePort();
	let connects = 0;
	const t = portTransport(
		() => {
			connects++;
			return fake.port;
		},
		() => undefined,
	);
	const a = t.call(req("a"));
	const b = t.call(req("b"));
	fake.reply({ id: "zzz" });
	fake.reply({ v: 1, id: "b", ok: true, value: "B" });
	fake.reply({ v: 1, id: "a", ok: true, value: "A" });
	expect(await a).toMatchObject({ value: "A" });
	expect(await b).toMatchObject({ value: "B" });
	expect(connects).toBe(1);
});

it("portTransport: обрыв отвергает ожидающих текстом Chrome, следующий вызов подключается заново", async () => {
	const fake = fakePort();
	let connects = 0;
	const t = portTransport(
		() => {
			connects++;
			return fake.port;
		},
		() => "Native host has exited.",
	);
	const a = t.call(req("a"));
	const b = t.call(req("b"));
	fake.drop();
	await expect(a).rejects.toThrow("Native host has exited.");
	await expect(b).rejects.toThrow("Native host has exited.");
	void t.call(req("c"));
	expect(connects).toBe(2);
});

it("callBridge не бросает: отказ транспорта — ok:false с кодом", async () => {
	const t = sendTransport(() =>
		Promise.reject(new Error("Specified native messaging host not found.")),
	);
	expect(await callBridge(t, "hello")).toMatchObject({
		ok: false,
		code: "no-host",
	});
});

it("bytesToBase64 совпадает с Buffer на 200 000 байт", () => {
	const bytes = new Uint8Array(200_000);
	for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + 7) % 256;
	expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
});

describe("createNativeBridge", () => {
	const reply = (value: unknown, id: string) => ({ v: 1, id, ok: true, value });
	/** Транспорт, который отвечает на любой запрос заданным `value` или ошибкой посредника. */
	const transportOf = (
		answer: (req: BridgeRequest) => Record<string, unknown>,
	) => ({
		call: async (req: BridgeRequest) => ({ v: 1, id: req.id, ...answer(req) }),
		close: () => undefined,
	});
	const HELLO = {
		bridge: "1.0",
		words: "1.1.0",
		libraryID: "lib",
		changedAt: "2026-11-04T10:00:00Z",
	};
	const SNAPSHOT = {
		changedAt: "2026-11-04T10:00:00Z",
		profiles: [{ id: "p", learningCode: "en", nativeCode: "ru" }],
		decks: [{ id: "d", name: "A2" }],
		entries: [{ profileID: "p", deckID: "d", term: "run" }],
	};

	it("hello разобран", async () => {
		const bridge = createNativeBridge(
			transportOf(() => ({ ok: true, value: HELLO })),
		);
		expect(await bridge.hello()).toEqual({ ok: true, value: HELLO });
		expect(reply(HELLO, "x")).toBeTruthy();
	});
	it("hello без changedAt — bad-reply", async () => {
		const { changedAt: _, ...bad } = HELLO;
		const bridge = createNativeBridge(
			transportOf(() => ({ ok: true, value: bad })),
		);
		expect(await bridge.hello()).toMatchObject({
			ok: false,
			code: "bad-reply",
		});
	});
	it("snapshot с changedAt и пакетом разобран", async () => {
		const bridge = createNativeBridge(
			transportOf(() => ({ ok: true, value: SNAPSHOT })),
		);
		expect(await bridge.snapshot()).toEqual({ ok: true, value: SNAPSHOT });
	});
	it("snapshot: cursor уходит в запрос, next и stage разобраны (М8)", async () => {
		const seen: BridgeRequest[] = [];
		const page = {
			...SNAPSHOT,
			entries: SNAPSHOT.entries.map((e) => ({ ...e, stage: "learning" })),
			next: "120",
		};
		const bridge = createNativeBridge(
			transportOf((req) => {
				seen.push(req);
				return { ok: true, value: page };
			}),
		);
		expect(await bridge.snapshot("40")).toEqual({ ok: true, value: page });
		await bridge.snapshot();
		expect(seen[0]).toMatchObject({ op: "snapshot", cursor: "40" });
		expect("cursor" in (seen[1] ?? {})).toBe(false);
	});
	it("snapshot без entries — bad-reply", async () => {
		const { entries: _, ...bad } = SNAPSHOT;
		const bridge = createNativeBridge(
			transportOf(() => ({ ok: true, value: bad })),
		);
		expect(await bridge.snapshot()).toMatchObject({
			ok: false,
			code: "bad-reply",
		});
	});
	it("ошибка посредника no-library проходит как есть", async () => {
		const bridge = createNativeBridge(
			transportOf(() => ({
				ok: false,
				code: "no-library",
				error: "Words ещё не запускали",
			})),
		);
		expect(await bridge.hello()).toEqual({
			ok: false,
			code: "no-library",
			error: "Words ещё не запускали",
		});
	});
});

describe("createNativeOutbound", () => {
	const seen: BridgeRequest[] = [];
	const transport = (answer: Record<string, unknown>) => ({
		call: async (req: BridgeRequest) => {
			seen.push(req);
			return { v: 1, id: req.id, ...answer };
		},
		close: () => undefined,
	});
	const ITEM = {
		learningCode: "en" as const,
		nativeCode: "ru" as const,
		deck: "К › В",
		term: "run",
	};

	it("push шлёт name и base64, ответ разобран", async () => {
		seen.length = 0;
		const out = createNativeOutbound(
			transport({ ok: true, value: { queued: "1-x.wordspack" } }),
		);
		expect(await out.push("p.wordspack", new Uint8Array([1, 2, 3]))).toEqual({
			ok: true,
			value: { queued: "1-x.wordspack" },
		});
		expect(seen[0]).toMatchObject({
			op: "push",
			name: "p.wordspack",
			pack: "AQID",
		});
	});

	it("remove шлёт items", async () => {
		seen.length = 0;
		const out = createNativeOutbound(
			transport({ ok: true, value: { queued: "1-x.wordsremove" } }),
		);
		expect(await out.remove([ITEM])).toMatchObject({ ok: true });
		expect(seen[0]).toMatchObject({ op: "remove", items: [ITEM] });
	});

	it("ответ без queued — bad-reply; ошибка посредника проходит как есть", async () => {
		expect(
			await createNativeOutbound(transport({ ok: true, value: {} })).remove([
				ITEM,
			]),
		).toMatchObject({ ok: false, code: "bad-reply" });
		expect(
			await createNativeOutbound(
				transport({ ok: false, code: "bad-request", error: "плохо" }),
			).push("p", new Uint8Array()),
		).toEqual({ ok: false, code: "bad-request", error: "плохо" });
	});
});

describe("createNativeTime (М10)", () => {
	const ITEM = {
		learningCode: "en",
		nativeCode: "ru",
		day: "2026-12-02",
		seconds: 90.5,
	};
	it("time.put шлёт device и items; ответ без queued — bad-reply", async () => {
		const seen: BridgeRequest[] = [];
		const answer = (value: unknown) =>
			createNativeTime({
				call: async (req) => {
					seen.push(req);
					return { v: 1, id: req.id, ok: true, value };
				},
				close: () => undefined,
			});
		expect(
			await answer({ queued: "1-x.wordstime" }).put("dev", [ITEM]),
		).toEqual({ ok: true, value: { queued: "1-x.wordstime" } });
		expect(seen[0]).toMatchObject({
			op: "time.put",
			device: "dev",
			items: [ITEM],
		});
		expect(await answer({}).put("dev", [ITEM])).toMatchObject({
			ok: false,
			code: "bad-reply",
		});
	});
});

describe("createNativeKeys (М9)", () => {
	const KNOWN = [
		{
			provider: "anthropic" as const,
			address: "https://api.anthropic.com",
			changedAt: 1,
		},
	];
	const ask = (value: unknown, seen: BridgeRequest[] = []) =>
		createNativeKeys({
			call: async (req) => {
				seen.push(req);
				return { v: 1, id: req.id, ok: true, value };
			},
			close: () => undefined,
		}).get(KNOWN);

	it("keys.get шлёт known, ответ разобран", async () => {
		const seen: BridgeRequest[] = [];
		const value = {
			items: [
				{ ...KNOWN[0], key: "k", changedAt: 2 },
				{ ...KNOWN[0], removed: true, changedAt: 3 },
			],
			keysChangedAt: 3,
		};
		expect(await ask(value, seen)).toEqual({ ok: true, value });
		expect(seen[0]).toMatchObject({ op: "keys.get", known: KNOWN });
	});

	it("ответ не по контракту — bad-reply без ключа в тексте", async () => {
		const result = await ask({
			items: [{ ...KNOWN[0], key: "SECRET", changedAt: "x" }],
			keysChangedAt: 3,
		});
		expect(result).toMatchObject({ ok: false, code: "bad-reply" });
		expect(JSON.stringify(result)).not.toContain("SECRET");
	});
});

it("hello: keysChangedAt — число; не число — как будто его нет", async () => {
	const hello = (keysChangedAt: unknown) =>
		createNativeBridge({
			call: async (req) => ({
				v: 1,
				id: req.id,
				ok: true,
				value: {
					bridge: "2",
					words: "2",
					libraryID: "x",
					changedAt: "y",
					keysChangedAt,
				},
			}),
			close: () => undefined,
		}).hello();
	expect(await hello(5)).toMatchObject({ value: { keysChangedAt: 5 } });
	expect(await hello("5")).toMatchObject({
		ok: true,
		value: { keysChangedAt: undefined },
	});
});
