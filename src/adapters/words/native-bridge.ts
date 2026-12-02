import * as v from "valibot";
import type { RemoveItem } from "../../core/outbox";
import type {
	BridgeHello,
	BridgeResult,
	WordsBridge,
	WordsOutbound,
} from "../../core/ports";
import { knownPackSchema } from "./wordspack-reader";

// Клиент моста к Words (docs/BRIDGE.md). Браузерные функции передаёт вызывающий: модуль не знает
// `#imports` и проверяется модульными тестами без подделки браузера.

export const BRIDGE_HOST = "com.words.bridge";

export type BridgeOp =
	| "hello"
	| "snapshot"
	| "push"
	| "remove"
	| "keys.put"
	| "keys.get"
	| "time.put";

export interface BridgeRequest {
	v: 1;
	id: string;
	op: BridgeOp;
	[key: string]: unknown;
}

export type BridgeReply =
	| { ok: true; value: unknown }
	| { ok: false; error: string; code: string };

export interface BridgeTransport {
	call(req: BridgeRequest): Promise<unknown>;
	close(): void;
}

/** То, что нужно от `runtime.Port`. */
export interface PortLike {
	postMessage(message: unknown): void;
	disconnect(): void;
	onMessage: { addListener(cb: (message: unknown) => void): void };
	onDisconnect: { addListener(cb: () => void): void };
}

export function bridgeRequest(
	op: BridgeOp,
	extra: Record<string, unknown> = {},
	newId: () => string = () => crypto.randomUUID(),
): BridgeRequest {
	return { v: 1, id: newId(), op, ...extra };
}

const replySchema = v.object({
	v: v.number(),
	id: v.string(),
	ok: v.boolean(),
	value: v.optional(v.unknown()),
	error: v.optional(v.string()),
	code: v.optional(v.string()),
});

export function parseReply(raw: unknown, id: string): BridgeReply {
	const parsed = v.safeParse(replySchema, raw);
	if (!parsed.success)
		return {
			ok: false,
			code: "bad-reply",
			error: "Посредник ответил не по контракту",
		};
	const reply = parsed.output;
	if (reply.v !== 1)
		return { ok: false, code: "version", error: `Версия протокола ${reply.v}` };
	if (reply.id !== id)
		return { ok: false, code: "bad-reply", error: "Ответ на другой запрос" };
	if (reply.ok) return { ok: true, value: reply.value };
	return {
		ok: false,
		code: reply.code ?? "unknown",
		error: reply.error ?? "Ошибка без текста",
	};
}

/** Код ошибки транспорта по тексту Chrome. */
export function transportCode(message: string): string {
	if (message.includes("not found")) return "no-host";
	if (message.includes("forbidden")) return "forbidden";
	if (message.includes("exited")) return "exited";
	if (message.includes("communicating")) return "comm";
	return "unknown";
}

/** `runtime.sendNativeMessage`: новый процесс посредника на каждый запрос. */
export function sendTransport(
	send: (host: string, message: unknown) => Promise<unknown>,
): BridgeTransport {
	return { call: (req) => send(BRIDGE_HOST, req), close: () => undefined };
}

/** `runtime.connectNative`: один процесс на много запросов, ответы разбираются по `id`. */
export function portTransport(
	connect: () => PortLike,
	lastError: () => string | undefined,
): BridgeTransport {
	type Pending = { resolve(v: unknown): void; reject(e: Error): void };
	const pending = new Map<string, Pending>();
	let port: PortLike | null = null;

	const open = (): PortLike => {
		if (port) return port;
		const next = connect();
		port = next;
		next.onMessage.addListener((message) => {
			const id = (message as { id?: unknown } | null)?.id;
			if (typeof id !== "string") return;
			const waiting = pending.get(id);
			if (!waiting) return;
			pending.delete(id);
			waiting.resolve(message);
		});
		next.onDisconnect.addListener(() => {
			const error = new Error(lastError() ?? "Native host has exited.");
			if (port === next) port = null;
			for (const waiting of pending.values()) waiting.reject(error);
			pending.clear();
		});
		return next;
	};

	return {
		call: (req) =>
			new Promise((resolve, reject) => {
				pending.set(req.id, { resolve, reject });
				try {
					open().postMessage(req);
				} catch (e) {
					pending.delete(req.id);
					reject(e instanceof Error ? e : new Error(String(e)));
				}
			}),
		close: () => {
			port?.disconnect();
			port = null;
		},
	};
}

/** Никогда не бросает: ошибка транспорта — `ok: false` с кодом. */
export async function callBridge(
	transport: BridgeTransport,
	op: BridgeOp,
	extra?: Record<string, unknown>,
): Promise<BridgeReply> {
	const req = bridgeRequest(op, extra);
	try {
		return parseReply(await transport.call(req), req.id);
	} catch (e) {
		const error = e instanceof Error ? e.message : String(e);
		return { ok: false, error, code: transportCode(error) };
	}
}

export function bytesToBase64(bytes: Uint8Array): string {
	let text = "";
	for (let i = 0; i < bytes.length; i += 0x8000)
		text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(text);
}

const helloSchema = v.object({
	bridge: v.string(),
	words: v.string(),
	libraryID: v.string(),
	changedAt: v.string(),
	features: v.optional(v.array(v.string())),
	// Не число — как будто поля нет: из-за ключей сверка слов не падает.
	keysChangedAt: v.fallback(v.optional(v.number()), undefined),
});

const snapshotSchema = v.object({
	...knownPackSchema.entries,
	changedAt: v.string(),
	next: v.optional(v.string()),
});

function checked<T>(
	reply: BridgeReply,
	parse: (value: unknown) => T | undefined,
	what: string,
): BridgeResult<T> {
	if (!reply.ok) return { ok: false, code: reply.code, error: reply.error };
	const value = parse(reply.value);
	if (value === undefined)
		return {
			ok: false,
			code: "bad-reply",
			error: `Посредник ответил не по контракту: ${what}`,
		};
	return { ok: true, value };
}

/** Порт `WordsBridge` поверх Native Messaging: ответы проверяются схемой. */
export function createNativeBridge(transport: BridgeTransport): WordsBridge {
	return {
		hello: async () =>
			checked<BridgeHello>(
				await callBridge(transport, "hello"),
				(value) => {
					const r = v.safeParse(helloSchema, value);
					return r.success ? r.output : undefined;
				},
				"hello",
			),
		snapshot: async (cursor) =>
			checked(
				await callBridge(
					transport,
					"snapshot",
					cursor === undefined ? {} : { cursor },
				),
				(value) => {
					const r = v.safeParse(snapshotSchema, value);
					return r.success ? r.output : undefined;
				},
				"snapshot",
			),
	};
}

const queuedSchema = v.object({ queued: v.string() });

/** Порт `WordsOutbound` поверх Native Messaging. */
export function createNativeOutbound(
	transport: BridgeTransport,
): WordsOutbound {
	const parse = (value: unknown) => {
		const r = v.safeParse(queuedSchema, value);
		return r.success ? r.output : undefined;
	};
	return {
		push: async (name, bytes) =>
			checked(
				await callBridge(transport, "push", {
					name,
					pack: bytesToBase64(bytes),
				}),
				parse,
				"push",
			),
		remove: async (items: RemoveItem[]) =>
			checked(
				await callBridge(transport, "remove", { items }),
				parse,
				"remove",
			),
	};
}

/** Время Practice за день (BRIDGE.md «Время Practice»): вся сумма, а не прибавка. */
export interface TimeItem {
	learningCode: string;
	nativeCode: string;
	day: string;
	seconds: number;
}

/** `time.put` поверх Native Messaging. */
export function createNativeTime(transport: BridgeTransport): {
	put(
		device: string,
		items: TimeItem[],
	): Promise<BridgeResult<{ queued: string }>>;
} {
	return {
		put: async (device, items) =>
			checked(
				await callBridge(transport, "time.put", { device, items }),
				(value) => {
					const r = v.safeParse(queuedSchema, value);
					return r.success ? r.output : undefined;
				},
				"time.put",
			),
	};
}

type KeyProvider = "anthropic" | "gemini" | "openai";

/** Ключ API или его удаление (BRIDGE.md «Ключи API»): `key` или `removed`. */
export interface KeyItem {
	provider: KeyProvider;
	address: string;
	model?: string;
	key?: string;
	removed?: true;
	/** Когда ключ ввели, сменили или удалили; 0 — неизвестно. */
	changedAt: number;
}

/** Что уже лежит в расширении, без самого ключа. */
export interface KeyKnown {
	provider: KeyProvider;
	address: string;
	changedAt: number;
}

const savedSchema = v.object({ saved: v.number() });

const keyItemSchema = v.object({
	provider: v.picklist(["anthropic", "gemini", "openai"]),
	address: v.string(),
	model: v.optional(v.string()),
	key: v.optional(v.string()),
	removed: v.optional(v.literal(true)),
	changedAt: v.number(),
});

const keysSchema = v.object({
	items: v.array(keyItemSchema),
	keysChangedAt: v.number(),
});

/** `keys.put` и `keys.get` поверх Native Messaging. Ошибки — значением, как у остальных команд. */
export function createNativeKeys(transport: BridgeTransport): {
	put(items: KeyItem[]): Promise<BridgeResult<{ saved: number }>>;
	get(
		known: KeyKnown[],
	): Promise<BridgeResult<{ items: KeyItem[]; keysChangedAt: number }>>;
} {
	return {
		put: async (items) =>
			checked(
				await callBridge(transport, "keys.put", { items }),
				(value) => {
					const r = v.safeParse(savedSchema, value);
					return r.success ? r.output : undefined;
				},
				"keys.put",
			),
		get: async (known) =>
			checked(
				await callBridge(transport, "keys.get", { known }),
				(value) => {
					const r = v.safeParse(keysSchema, value);
					return r.success ? r.output : undefined;
				},
				"keys.get",
			),
	};
}
