import { type LangPair, pairKey } from "../../../core/languages";
import type {
	PackAvailability,
	Translator,
	TranslatorPack,
} from "../../../core/ports";
import { chromeInfo } from "../../translators/chrome";
import type { PackAnswer, WebMessage } from "./messages";

// Перевод без ключа в чужом iframe (этап Л4c, DECISIONS п. 225). Политика `translator` по умолчанию
// `self`: в кадре плеера другого домена встроенного переводчика Chrome нет, а у верхней страницы
// вкладки он есть. Кадр отдаёт строки верхней странице через фон и получает перевод обратно. Ядро
// этого не знает: для него это тот же `TranslatorPack`. Пара (Я3) едет в каждом сообщении.
// Без `#imports`: файл проверяют тесты.

type PackRequest = Extract<WebMessage, { op: "pack" }>;
type PackCall = Omit<PackRequest, "channel" | "requester">;
export type SendPack = (call: PackCall) => Promise<PackAnswer | undefined>;

const failure = (answer: PackAnswer | undefined) =>
	new Error(
		answer && !answer.ok ? answer.error : "верхняя страница не ответила",
	);

/** Переводчик верхней страницы: строки уходят ей, обратно — по одной на строку. */
function relayTranslator(send: SendPack, pair: LangPair): Translator {
	return {
		// Тот же ключ кэша, что у прямого перевода Chrome: одна запись на дорожку.
		info: chromeInfo(pair),
		async translateBatch(cues, signal) {
			const counts = cues.map((cue) => cue.text.split("\n").length);
			const lines = cues.flatMap((cue) => cue.text.split("\n"));
			const answer = await send({
				op: "pack",
				call: "translate",
				...pair,
				lines,
			});
			// Пачку в верхней странице не отменить: опоздавший ответ выбрасываем.
			if (signal?.aborted) throw signal.reason;
			if (!answer?.ok || answer.lines?.length !== lines.length)
				throw new Error("перевод верхней страницы не пришёл");
			const out = answer.lines;
			let at = 0;
			return {
				items: cues.map((cue, i) => {
					const n = counts[i] ?? 1;
					const ru = out.slice(at, at + n).join("\n");
					at += n;
					return { id: cue.id, ru };
				}),
			};
		},
	};
}

/** Пакет кадра, который переводит верхняя страница; `progress` — ход скачивания от неё. */
export function createRelayPack(
	send: SendPack,
): TranslatorPack & { progress(loaded: number): void } {
	let onProgress: ((loaded: number) => void) | null = null;
	return {
		async availability(pair) {
			const answer = await send({ op: "pack", call: "availability", ...pair });
			return answer?.ok && answer.availability
				? answer.availability
				: "unavailable";
		},
		async open(pair) {
			const answer = await send({ op: "pack", call: "open", ...pair });
			if (!answer?.ok) throw failure(answer);
			return relayTranslator(send, pair);
		},
		install(pair, progress) {
			onProgress = progress;
			// Синхронно, без `await` до отправки: клик в плеере активирует и верхнюю страницу, но
			// ненадолго — скачивание там должно начаться сразу.
			const sent = send({ op: "pack", call: "install", ...pair });
			return sent
				.then((answer) => {
					if (!answer?.ok) throw failure(answer);
					return relayTranslator(send, pair);
				})
				.finally(() => {
					onProgress = null;
				});
		},
		async downloadMb(pair) {
			const answer = await send({ op: "pack", call: "size", ...pair });
			if (!answer?.ok || answer.mb === undefined) throw failure(answer);
			return answer.mb;
		},
		progress(loaded) {
			onProgress?.(loaded);
		},
	};
}

/**
 * Пакет кадра «любого сайта»: свой переводчик, а если его нет (чужой iframe) — переводчик
 * верхней страницы. Путь выбирается при `availability()`: runner спрашивает его первым.
 * Пару, которую Chrome не переводит (`unsupported`), свой переводчик знает сам — просить некого.
 */
export function createWebPack(deps: {
	local: TranslatorPack;
	relay: TranslatorPack;
	/** Кадр — сама верхняя страница: просить некого. */
	top: boolean;
}): TranslatorPack {
	let chosen = deps.local;
	return {
		async availability(pair): Promise<PackAvailability> {
			const own = await deps.local.availability(pair);
			if (own !== "unavailable" || deps.top) {
				chosen = deps.local;
				return own;
			}
			chosen = deps.relay;
			return deps.relay.availability(pair);
		},
		install: (pair, onProgress) => chosen.install(pair, onProgress),
		open: (pair) => chosen.open(pair),
		downloadMb: (pair) =>
			chosen.downloadMb?.(pair) ??
			Promise.reject(new Error("размер неизвестен")),
	};
}

/** Сторона верхней страницы: держит свои переводчики Chrome по парам и отвечает кадрам вкладки. */
export function createPackHost(
	pack: TranslatorPack,
	sendProgress: (to: number, loaded: number) => void,
): { handle(req: PackRequest): Promise<PackAnswer> } {
	const translators = new Map<string, Promise<Translator>>();
	const opened = (pair: LangPair) => {
		const key = pairKey(pair);
		let translator = translators.get(key);
		if (!translator) {
			translator = pack.open(pair);
			translators.set(key, translator);
		}
		return translator;
	};
	return {
		handle(req) {
			const pair: LangPair = { from: req.from, to: req.to };
			const key = pairKey(pair);
			// `install` — первой строкой, без `await`: жест пользователя ещё жив.
			const installing =
				req.call === "install"
					? pack.install(pair, (loaded) =>
							sendProgress(req.requester ?? 0, loaded),
						)
					: null;
			if (installing) translators.set(key, installing);
			return (async (): Promise<PackAnswer> => {
				try {
					switch (req.call) {
						case "availability":
							return { ok: true, availability: await pack.availability(pair) };
						case "size":
							return { ok: true, mb: (await pack.downloadMb?.(pair)) ?? 0 };
						case "open":
							await opened(pair);
							return { ok: true };
						case "install":
							await installing;
							return { ok: true };
						case "translate": {
							const lines = req.lines ?? [];
							const t = await opened(pair);
							const { items } = await t.translateBatch(
								lines.map((text, i) => ({
									id: String(i),
									startMs: 0,
									endMs: 0,
									text,
								})),
							);
							return {
								ok: true,
								lines: lines.map(
									(_, i) => items.find((x) => x.id === String(i))?.ru ?? "",
								),
							};
						}
					}
				} catch (error) {
					if (req.call !== "availability" && req.call !== "size")
						translators.delete(key);
					return { ok: false, error: String(error) };
				}
			})();
		},
	};
}
