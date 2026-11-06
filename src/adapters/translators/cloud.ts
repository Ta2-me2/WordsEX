import type { Cue } from "../../core/cues";
import type { LookupAnswer, Translator } from "../../core/ports";
import {
	failureOf,
	type ProviderFailure,
	providerError,
} from "../../core/retry";
import type {
	BatchContext,
	BatchOutcome,
	ChatRequest,
	Prep,
	SceneRequest,
	TranslatorInfo,
} from "../../core/translation";

// Облачный переводчик живёт в service worker: там ключ, туда не дотянется страница.
// Контент-скрипт держит прокси с тем же `Translator` и ходит в фон по порту `words-ex:llm`.

export const LLM_PORT = "words-ex:llm";

// Каждый запрос несёт `info` прокси: фон переводит тем провайдером и моделью, под чей ключ кэша
// вкладка положит ответ, даже если настройки сменились посреди перевода.
type Request =
	| {
			id: number;
			op: "prepare";
			info: TranslatorInfo;
			cues: Cue[];
			videoKey?: string;
	  }
	| {
			id: number;
			op: "batch";
			info: TranslatorInfo;
			cues: Cue[];
			context?: BatchContext;
	  }
	| { id: number; op: "lookup"; info: TranslatorInfo; req: SceneRequest }
	| { id: number; op: "explain"; info: TranslatorInfo; req: SceneRequest }
	| { id: number; op: "chat"; info: TranslatorInfo; req: ChatRequest }
	| { id: number; op: "cancel" }
	| { id: number; op: "ping" };

// Поля сбоя (код, `Retry-After`, обрыв связи): по ним вкладка решает — ключ, повтор или запасной.
type Response =
	| { id: number; ok: true; value: unknown }
	| ({ id: number; ok: false; error: string } & ProviderFailure);

// Кусок ответа потоком (объяснение, F13): приходит до `Response` того же запроса.
type Chunk = { id: number; chunk: string };

/** То, что берём у `runtime.Port`: в тестах — пара поддельных портов. */
export interface PortLike {
	name: string;
	postMessage(message: unknown): void;
	disconnect(): void;
	onMessage: { addListener(cb: (message: unknown) => void): void };
	onDisconnect: { addListener(cb: () => void): void };
}

/**
 * В фоне: отвечает на запросы одного порта. Переводчик берётся на каждый запрос по его `info` —
 * ключ могли поменять в настройках; нет ключа — `null`. Порт закрылся — запросы в полёте отменяются.
 */
export function serveLlmPort(
	port: PortLike,
	translator: (info: TranslatorInfo) => Promise<Translator | null>,
) {
	const running = new Map<number, AbortController>();
	let closed = false;
	port.onDisconnect.addListener(() => {
		closed = true;
		for (const abort of running.values()) abort.abort();
		running.clear();
	});
	port.onMessage.addListener((message) => {
		const req = message as Request;
		if (req.op === "ping") return;
		if (req.op === "cancel") {
			running.get(req.id)?.abort();
			running.delete(req.id);
			return;
		}
		const abort = new AbortController();
		running.set(req.id, abort);
		const reply = (res: Response) => {
			if (!running.has(req.id)) return;
			running.delete(req.id);
			if (!closed) port.postMessage(res);
		};
		(async () => {
			const t = await translator(req.info);
			if (!t)
				throw new Error(`нет ключа: ${req.info.label ?? req.info.provider}`);
			if (req.op === "prepare") {
				if (!t.prepare) throw new Error("переводчик без подготовки");
				return t.prepare(req.cues, abort.signal, { videoKey: req.videoKey });
			}
			if (req.op === "lookup") {
				if (!t.lookup) throw new Error("переводчик без значения в сцене");
				return t.lookup(req.req, abort.signal);
			}
			if (req.op === "explain") {
				if (!t.explain) throw new Error("переводчик без объяснения");
				return t.explain(req.req, abort.signal, (chunk) => {
					if (running.has(req.id) && !closed)
						port.postMessage({ id: req.id, chunk } satisfies Chunk);
				});
			}
			if (req.op === "chat") {
				if (!t.chat) throw new Error("переводчик без чата");
				return t.chat(req.req, abort.signal, (chunk) => {
					if (running.has(req.id) && !closed)
						port.postMessage({ id: req.id, chunk } satisfies Chunk);
				});
			}
			return t.translateBatch(req.cues, abort.signal, req.context);
		})().then(
			(value) => reply({ id: req.id, ok: true, value }),
			(error: unknown) => {
				// Сбой видно и в консоли фона, рядом с расходом токенов: так проще понять причину.
				if (!abort.signal.aborted)
					console.warn(
						`[Words EX] ${req.info.label ?? req.info.provider} ${req.op}: запрос не удался`,
						failureOf(error),
						error,
					);
				reply({
					id: req.id,
					ok: false,
					error: String(error),
					...failureOf(error),
				});
			},
		);
	});
}

// Пока ждём ответа, напоминаем фону о себе: сообщение продлевает жизнь service worker.
const PING_MS = 20_000;

/** В контент-скрипте: прокси облачного переводчика. Порт открывается при первом запросе. */
export function createCloudTranslator(
	info: TranslatorInfo,
	connect: () => PortLike,
): Translator {
	let port: PortLike | null = null;
	let nextId = 0;
	let ping: ReturnType<typeof setInterval> | null = null;
	const pending = new Map<
		number,
		{
			resolve: (value: unknown) => void;
			reject: (error: Error) => void;
			onChunk?: (chunk: string) => void;
		}
	>();

	const settle = () => {
		if (pending.size || !ping) return;
		clearInterval(ping);
		ping = null;
	};

	const open = (): PortLike => {
		if (port) return port;
		const p = connect();
		p.onMessage.addListener((message) => {
			const res = message as Response | Chunk;
			const waiting = pending.get(res.id);
			if (!waiting) return;
			if ("chunk" in res) return waiting.onChunk?.(res.chunk);
			pending.delete(res.id);
			settle();
			if (res.ok) waiting.resolve(res.value);
			else waiting.reject(providerError(res.error, failureOf(res)));
		});
		// Фон перезапустился или выгрузился: ждущие падают как при обрыве связи — повтор откроет
		// новый порт.
		p.onDisconnect.addListener(() => {
			if (port === p) port = null;
			for (const waiting of pending.values())
				waiting.reject(providerError("фон отключился", { network: true }));
			pending.clear();
			settle();
		});
		port = p;
		return p;
	};

	const call = (
		req: Exclude<Request, { op: "cancel" | "ping" }>,
		signal?: AbortSignal,
		onChunk?: (chunk: string) => void,
	): Promise<unknown> =>
		new Promise((resolve, reject) => {
			if (signal?.aborted) return reject(signal.reason);
			const p = open();
			pending.set(req.id, { resolve, reject, onChunk });
			ping ??= setInterval(
				() => port?.postMessage({ id: -1, op: "ping" }),
				PING_MS,
			);
			signal?.addEventListener(
				"abort",
				() => {
					if (!pending.delete(req.id)) return;
					settle();
					port?.postMessage({ id: req.id, op: "cancel" });
					reject(signal.reason);
				},
				{ once: true },
			);
			p.postMessage(req);
		});

	return {
		info,
		prepare: async (cues, signal, scope) =>
			(await call(
				{
					id: nextId++,
					op: "prepare",
					info,
					cues: [...cues],
					videoKey: scope?.videoKey,
				},
				signal,
			)) as Prep,
		translateBatch: async (cues, signal, context) =>
			(await call(
				{ id: nextId++, op: "batch", info, cues: [...cues], context },
				signal,
			)) as BatchOutcome,
		lookup: async (req, signal) =>
			(await call(
				{ id: nextId++, op: "lookup", info, req },
				signal,
			)) as LookupAnswer,
		explain: async (req, signal, onText) =>
			(await call(
				{ id: nextId++, op: "explain", info, req },
				signal,
				onText,
			)) as string,
		chat: async (req, signal, onText) =>
			(await call(
				{ id: nextId++, op: "chat", info, req },
				signal,
				onText,
			)) as string,
	};
}
