import type { Cue } from "../../core/cues";
import type { Translator } from "../../core/ports";
import type {
	BatchContext,
	BatchItem,
	Prep,
	TranslatorInfo,
} from "../../core/translation";

// Облачный переводчик живёт в service worker: там ключ, туда не дотянется страница.
// Контент-скрипт держит прокси с тем же `Translator` и ходит в фон по порту `words-ex:llm`.

export const LLM_PORT = "words-ex:llm";

type Request =
	| { id: number; op: "prepare"; cues: Cue[]; videoKey?: string }
	| { id: number; op: "batch"; cues: Cue[]; context?: BatchContext }
	| { id: number; op: "cancel" }
	| { id: number; op: "ping" };

// `status` — HTTP-код ошибки API: по 401 вкладка понимает, что ключ не подошёл.
type Response =
	| { id: number; ok: true; value: unknown }
	| { id: number; ok: false; error: string; status?: number };

/** То, что берём у `runtime.Port`: в тестах — пара поддельных портов. */
export interface PortLike {
	name: string;
	postMessage(message: unknown): void;
	disconnect(): void;
	onMessage: { addListener(cb: (message: unknown) => void): void };
	onDisconnect: { addListener(cb: () => void): void };
}

/**
 * В фоне: отвечает на запросы одного порта. Переводчик берётся на каждый запрос —
 * ключ могли поменять в настройках. Порт закрылся — запросы в полёте отменяются.
 */
export function serveLlmPort(
	port: PortLike,
	translator: () => Promise<Translator | null>,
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
			const t = await translator();
			if (!t) throw new Error("нет ключа Anthropic");
			if (req.op === "prepare") {
				if (!t.prepare) throw new Error("переводчик без подготовки");
				return t.prepare(req.cues, abort.signal, { videoKey: req.videoKey });
			}
			return t.translateBatch(req.cues, abort.signal, req.context);
		})().then(
			(value) => reply({ id: req.id, ok: true, value }),
			(error: unknown) =>
				reply({
					id: req.id,
					ok: false,
					error: String(error),
					status: statusOf(error),
				}),
		);
	});
}

const statusOf = (error: unknown) => {
	const status = (error as { status?: unknown } | null)?.status;
	return typeof status === "number" ? status : undefined;
};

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
		{ resolve: (value: unknown) => void; reject: (error: Error) => void }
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
			const res = message as Response;
			const waiting = pending.get(res.id);
			if (!waiting) return;
			pending.delete(res.id);
			settle();
			if (res.ok) waiting.resolve(res.value);
			else
				waiting.reject(
					Object.assign(new Error(res.error), { status: res.status }),
				);
		});
		// Фон перезапустился или выгрузился: ждущие падают, следующий запрос откроет новый порт.
		p.onDisconnect.addListener(() => {
			if (port === p) port = null;
			for (const waiting of pending.values())
				waiting.reject(new Error("фон отключился"));
			pending.clear();
			settle();
		});
		port = p;
		return p;
	};

	const call = (
		req: Exclude<Request, { op: "cancel" | "ping" }>,
		signal?: AbortSignal,
	): Promise<unknown> =>
		new Promise((resolve, reject) => {
			if (signal?.aborted) return reject(signal.reason);
			const p = open();
			pending.set(req.id, { resolve, reject });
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
					cues: [...cues],
					videoKey: scope?.videoKey,
				},
				signal,
			)) as Prep,
		translateBatch: async (cues, signal, context) =>
			(await call(
				{ id: nextId++, op: "batch", cues: [...cues], context },
				signal,
			)) as BatchItem[],
	};
}
