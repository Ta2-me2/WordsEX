import { afterEach, describe, expect, it, vi } from "vitest";
import { CLAUDE_INFO } from "../../src/adapters/translators/anthropic";
import {
	createCloudTranslator,
	LLM_PORT,
	type PortLike,
	serveLlmPort,
} from "../../src/adapters/translators/cloud";
import { geminiInfo } from "../../src/adapters/translators/gemini";
import type { Cue } from "../../src/core/cues";
import type { Translator } from "../../src/core/ports";
import type {
	ChatRequest,
	Prep,
	TranslatorInfo,
} from "../../src/core/translation";

const cues: Cue[] = [
	{ id: "0", startMs: 0, endMs: 1, text: "Hi" },
	{ id: "1", startMs: 1, endMs: 2, text: "Bye" },
];
const PREP: Prep = { glossary: [], characters: [], synopsis: "s" };

// Пара портов, как у `runtime.connect`: сообщения идут асинхронно и копией.
function portPair(): [PortLike, PortLike, () => void] {
	const make = () => {
		const message: ((m: unknown) => void)[] = [];
		const disconnect: (() => void)[] = [];
		return { message, disconnect };
	};
	const a = make();
	const b = make();
	let open = true;
	const port = (
		self: ReturnType<typeof make>,
		other: ReturnType<typeof make>,
	): PortLike => ({
		name: LLM_PORT,
		postMessage: (m) => {
			if (!open) throw new Error("порт закрыт");
			const copy = structuredClone(m);
			queueMicrotask(() => {
				for (const cb of other.message) cb(copy);
			});
		},
		disconnect: () => close(other),
		onMessage: { addListener: (cb) => self.message.push(cb) },
		onDisconnect: { addListener: (cb) => self.disconnect.push(cb) },
	});
	// Как в Chrome: onDisconnect получает только другая сторона.
	const close = (side: ReturnType<typeof make>) => {
		open = false;
		for (const cb of side.disconnect) cb();
	};
	return [port(a, b), port(b, a), () => close(b)];
}

function bridge(translator: Translator | null) {
	const [content, background, closeFromContent] = portPair();
	serveLlmPort(background, async () => translator);
	const proxy = createCloudTranslator(CLAUDE_INFO, () => content);
	return { proxy, closeFromContent };
}

afterEach(() => vi.useRealTimers());

describe("облачный переводчик через фон", () => {
	it("пачка и контекст уходят в фон, ответ возвращается", async () => {
		const translateBatch = vi.fn(
			async (
				batch: readonly Cue[],
				_signal?: AbortSignal,
				_context?: unknown,
			) => ({
				items: batch.map((c) => ({ id: c.id, ru: `ru ${c.text}`, idioms: [] })),
			}),
		);
		const { proxy } = bridge({ info: CLAUDE_INFO, translateBatch });
		const out = await proxy.translateBatch(cues, undefined, {
			before: [],
			after: [],
			prep: PREP,
		});
		expect(out.items.map((i) => i.ru)).toEqual(["ru Hi", "ru Bye"]);
		expect(translateBatch.mock.calls[0]?.[2]).toEqual({
			before: [],
			after: [],
			prep: PREP,
		});
	});

	it("серия (videoKey) доходит до фона: и с пачкой, и с подготовкой", async () => {
		const prepare = vi.fn(
			async (
				_cues: readonly Cue[],
				_signal?: AbortSignal,
				_scope?: { videoKey?: string },
			) => PREP,
		);
		const translateBatch = vi.fn(
			async (
				_cues: readonly Cue[],
				_signal?: AbortSignal,
				_context?: unknown,
			) => ({ items: [] }),
		);
		const { proxy } = bridge({ info: CLAUDE_INFO, prepare, translateBatch });
		await proxy.prepare?.(cues, undefined, { videoKey: "netflix:7" });
		await proxy.translateBatch(cues, undefined, {
			before: [],
			after: [],
			videoKey: "netflix:7",
		});
		expect(prepare.mock.calls[0]?.[2]).toEqual({ videoKey: "netflix:7" });
		expect(translateBatch.mock.calls[0]?.[2]).toMatchObject({
			videoKey: "netflix:7",
		});
	});

	it("подготовка через фон", async () => {
		const { proxy } = bridge({
			info: CLAUDE_INFO,
			prepare: async () => PREP,
			translateBatch: async () => ({ items: [] }),
		});
		expect(await proxy.prepare?.(cues)).toEqual(PREP);
	});

	it("прокси с тем же info: ключ кэша — как у Claude в фоне", () => {
		expect(bridge(null).proxy.info).toBe(CLAUDE_INFO);
	});

	it("нет ключа — ошибка, пачка пропускается", async () => {
		const { proxy } = bridge(null);
		await expect(proxy.translateBatch(cues)).rejects.toThrow("нет ключа");
	});

	it("фон берёт переводчик по info прокси — и для пачки, и для подготовки", async () => {
		const [content, background] = portPair();
		const asked: TranslatorInfo[] = [];
		const info = geminiInfo("gemini-2.5-flash-lite", true);
		serveLlmPort(background, async (wanted) => {
			asked.push(wanted);
			return {
				info: wanted,
				prepare: async () => PREP,
				translateBatch: async () => ({ items: [] }),
			};
		});
		const proxy = createCloudTranslator(info, () => content);
		await proxy.prepare?.(cues);
		await proxy.translateBatch(cues);
		expect(asked).toEqual([info, info]);
	});

	it("нет ключа Gemini — ошибка с именем провайдера", async () => {
		const [content, background] = portPair();
		serveLlmPort(background, async () => null);
		const proxy = createCloudTranslator(geminiInfo(), () => content);
		await expect(proxy.translateBatch(cues)).rejects.toThrow(
			"нет ключа: Gemini 3.5 Flash-Lite",
		);
	});

	it("ошибка переводчика в фоне доходит до контент-скрипта", async () => {
		const { proxy } = bridge({
			info: CLAUDE_INFO,
			translateBatch: () => Promise.reject(new Error("429")),
		});
		await expect(proxy.translateBatch(cues)).rejects.toThrow("429");
	});

	it("HTTP-код ошибки API доходит до контент-скрипта: по 401 видно, что ключ не подошёл", async () => {
		const { proxy } = bridge({
			info: CLAUDE_INFO,
			translateBatch: () =>
				Promise.reject(
					Object.assign(new Error("invalid x-api-key"), { status: 401 }),
				),
		});
		await expect(proxy.translateBatch(cues)).rejects.toMatchObject({
			status: 401,
		});
	});

	it("отказ модели по фразам доходит до контент-скрипта с причиной", async () => {
		const { proxy } = bridge({
			info: CLAUDE_INFO,
			translateBatch: async () => ({
				items: [{ id: "a", ru: "Привет" }],
				failed: [{ id: "b", reason: "refusal" }],
			}),
		});
		expect((await proxy.translateBatch(cues)).failed).toEqual([
			{ id: "b", reason: "refusal" },
		]);
	});

	it("признаки сбоя доходят до контент-скрипта: 429 с Retry-After, обрыв связи", async () => {
		const limited = bridge({
			info: CLAUDE_INFO,
			translateBatch: () =>
				Promise.reject(
					Object.assign(new Error("429"), { status: 429, retryAfterMs: 3000 }),
				),
		});
		await expect(limited.proxy.translateBatch(cues)).rejects.toMatchObject({
			status: 429,
			retryAfterMs: 3000,
		});
		const offline = bridge({
			info: CLAUDE_INFO,
			translateBatch: () =>
				Promise.reject(Object.assign(new Error("сеть"), { network: true })),
		});
		await expect(offline.proxy.translateBatch(cues)).rejects.toMatchObject({
			network: true,
		});
	});

	it("отмена в контент-скрипте отменяет запрос в фоне", async () => {
		let seen: AbortSignal | undefined;
		const { proxy } = bridge({
			info: CLAUDE_INFO,
			translateBatch: (_, signal) => {
				seen = signal;
				return new Promise(() => {});
			},
		});
		const abort = new AbortController();
		const pending = proxy.translateBatch(cues, abort.signal);
		await vi.waitFor(() => expect(seen).toBeDefined());
		abort.abort();
		await expect(pending).rejects.toBeDefined();
		await vi.waitFor(() => expect(seen?.aborted).toBe(true));
	});

	it("порт закрылся — запросы в фоне отменены", async () => {
		let seen: AbortSignal | undefined;
		const { proxy, closeFromContent } = bridge({
			info: CLAUDE_INFO,
			translateBatch: (_, signal) => {
				seen = signal;
				return new Promise(() => {});
			},
		});
		void proxy.translateBatch(cues).catch(() => {});
		await vi.waitFor(() => expect(seen).toBeDefined());
		closeFromContent();
		expect(seen?.aborted).toBe(true);
	});

	it("фон отключился — ждущий запрос падает, следующий открывает новый порт", async () => {
		const ports: [PortLike, PortLike, () => void][] = [];
		let calls = 0;
		const translator: Translator = {
			info: CLAUDE_INFO,
			translateBatch: async (batch) => {
				calls++;
				if (calls === 1) return new Promise(() => {});
				return { items: batch.map((c) => ({ id: c.id, ru: "ok" })) };
			},
		};
		const proxy = createCloudTranslator(CLAUDE_INFO, () => {
			const pair = portPair();
			serveLlmPort(pair[1], async () => translator);
			ports.push(pair);
			return pair[0];
		});
		const first = proxy.translateBatch(cues);
		await vi.waitFor(() => expect(calls).toBe(1));
		// Фон выгрузился: контент-скрипт получает onDisconnect.
		ports[0]?.[1].disconnect();
		// Как обрыв связи: ядро повторит, повтор откроет новый порт.
		await expect(first).rejects.toMatchObject({
			message: "фон отключился",
			network: true,
		});
		expect((await proxy.translateBatch(cues)).items.map((i) => i.ru)).toEqual([
			"ok",
			"ok",
		]);
		expect(ports).toHaveLength(2);
	});

	it("пока ждём ответа — пинг фону раз в 20 с, после ответа пинг стихает", async () => {
		vi.useFakeTimers();
		const posted: unknown[] = [];
		const [content, background] = portPair();
		let finish = () => {};
		serveLlmPort(background, async () => ({
			info: CLAUDE_INFO,
			translateBatch: (batch) =>
				new Promise((resolve) => {
					finish = () =>
						resolve({ items: batch.map((c) => ({ id: c.id, ru: "ok" })) });
				}),
		}));
		background.onMessage.addListener((m) => posted.push(m));
		const proxy = createCloudTranslator(CLAUDE_INFO, () => content);
		const pending = proxy.translateBatch(cues);
		await vi.advanceTimersByTimeAsync(41_000);
		const pings = () =>
			posted.filter((m) => (m as { op: string }).op === "ping").length;
		expect(pings()).toBe(2);
		finish();
		await pending;
		await vi.advanceTimersByTimeAsync(60_000);
		expect(pings()).toBe(2);
	});
});

describe("слой 2 попапа через фон", () => {
	const scene = { cue: cues[0] as Cue, before: [], after: [cues[1] as Cue] };
	const none = async () => ({ items: [] });

	it("значение в сцене: запрос с репликой и соседями доходит до фона, ответ — обратно", async () => {
		const { proxy } = bridge({
			info: CLAUDE_INFO,
			translateBatch: none,
			lookup: async (req) => ({
				lemma: "hi",
				meaning: `${req.term} в «${req.cue.text}», после «${req.after[0]?.text}»`,
			}),
		});
		expect(await proxy.lookup?.({ ...scene, term: "Hi" })).toEqual({
			lemma: "hi",
			meaning: "Hi в «Hi», после «Bye»",
		});
	});

	it("объяснение: куски потока приходят до итога, по порядку", async () => {
		let release = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		const { proxy } = bridge({
			info: CLAUDE_INFO,
			translateBatch: none,
			explain: async (_req, _signal, onText) => {
				onText?.("Это ");
				onText?.("приветствие.");
				await gate;
				return "Это приветствие.";
			},
		});
		const deltas: string[] = [];
		let done = false;
		const pending = proxy
			.explain?.(scene, undefined, (d) => deltas.push(d))
			.then((text) => {
				done = true;
				return text;
			});
		await vi.waitFor(() => expect(deltas).toEqual(["Это ", "приветствие."]));
		expect(done).toBe(false);
		release();
		expect(await pending).toBe("Это приветствие.");
	});

	it("чат игры (Д6): отчёт проверки доходит до фона, куски — до итога", async () => {
		let release = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		let got: ChatRequest | undefined;
		const { proxy } = bridge({
			info: CLAUDE_INFO,
			translateBatch: none,
			chat: async (req, _signal, onText) => {
				got = req;
				onText?.("Слово ");
				onText?.("**hi**.");
				await gate;
				return "Слово **hi**.";
			},
		});
		const deltas: string[] = [];
		let done = false;
		const pending = proxy
			.chat?.(
				{
					...scene,
					dictation: "Dictated phrase: Hi",
					turns: [{ role: "user", text: "Explain my mistakes" }],
				},
				undefined,
				(d) => deltas.push(d),
			)
			.then((text) => {
				done = true;
				return text;
			});
		await vi.waitFor(() => expect(deltas).toEqual(["Слово ", "**hi**."]));
		expect(got?.dictation).toBe("Dictated phrase: Hi");
		expect(done).toBe(false);
		release();
		expect(await pending).toBe("Слово **hi**.");
	});

	it("отмена посреди потока отменяет объяснение в фоне, куски больше не идут", async () => {
		let seen: AbortSignal | undefined;
		let emit: (d: string) => void = () => {};
		const { proxy } = bridge({
			info: CLAUDE_INFO,
			translateBatch: none,
			explain: (_req, signal, onText) => {
				seen = signal;
				emit = (d) => onText?.(d);
				onText?.("начало");
				return new Promise(() => {});
			},
		});
		const deltas: string[] = [];
		const abort = new AbortController();
		const pending = proxy.explain?.(scene, abort.signal, (d) => deltas.push(d));
		await vi.waitFor(() => expect(deltas).toEqual(["начало"]));
		abort.abort();
		await expect(pending).rejects.toBeDefined();
		await vi.waitFor(() => expect(seen?.aborted).toBe(true));
		emit("хвост");
		await new Promise((r) => setTimeout(r, 0));
		expect(deltas).toEqual(["начало"]);
	});

	it("фон отключился посреди потока — сбой с признаком network", async () => {
		const [content, background] = portPair();
		serveLlmPort(background, async () => ({
			info: CLAUDE_INFO,
			translateBatch: none,
			explain: (_req, _signal, onText) => {
				onText?.("начало");
				return new Promise(() => {});
			},
		}));
		const proxy = createCloudTranslator(CLAUDE_INFO, () => content);
		const deltas: string[] = [];
		const pending = proxy.explain?.(scene, undefined, (d) => deltas.push(d));
		await vi.waitFor(() => expect(deltas).toEqual(["начало"]));
		background.disconnect();
		await expect(pending).rejects.toMatchObject({ network: true });
	});

	it("переводчик без слоя 2 в фоне — ошибка, а не тишина", async () => {
		const { proxy } = bridge({ info: CLAUDE_INFO, translateBatch: none });
		await expect(proxy.lookup?.({ ...scene, term: "Hi" })).rejects.toThrow(
			/без значения в сцене/,
		);
	});
});
