import type {
	PackAvailability,
	Translator,
	TranslatorPack,
} from "../../../core/ports";
import { CHROME_INFO } from "../../translators/chrome";
import type { PackAnswer, WebMessage } from "./messages";

// Перевод без ключа в чужом iframe (этап Л4c, DECISIONS п. 225). Политика `translator` по умолчанию
// `self`: в кадре плеера другого домена встроенного переводчика Chrome нет, а у верхней страницы
// вкладки он есть. Кадр отдаёт строки верхней странице через фон и получает перевод обратно. Ядро
// этого не знает: для него это тот же `TranslatorPack`. Без `#imports`: файл проверяют тесты.

type PackRequest = Extract<WebMessage, { op: "pack" }>;
type PackCall = Omit<PackRequest, "channel" | "requester">;
export type SendPack = (call: PackCall) => Promise<PackAnswer | undefined>;

const failure = (answer: PackAnswer | undefined) =>
	new Error(
		answer && !answer.ok ? answer.error : "верхняя страница не ответила",
	);

/** Переводчик верхней страницы: строки уходят ей, обратно — по одной на строку. */
function relayTranslator(send: SendPack): Translator {
	return {
		// Тот же ключ кэша, что у прямого перевода Chrome: одна запись на дорожку.
		info: CHROME_INFO,
		async translateBatch(cues, signal) {
			const counts = cues.map((cue) => cue.text.split("\n").length);
			const lines = cues.flatMap((cue) => cue.text.split("\n"));
			const answer = await send({ op: "pack", call: "translate", lines });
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
		async availability() {
			const answer = await send({ op: "pack", call: "availability" });
			return answer?.ok && answer.availability
				? answer.availability
				: "unavailable";
		},
		async open() {
			const answer = await send({ op: "pack", call: "open" });
			if (!answer?.ok) throw failure(answer);
			return relayTranslator(send);
		},
		install(progress) {
			onProgress = progress;
			// Синхронно, без `await` до отправки: клик в плеере активирует и верхнюю страницу, но
			// ненадолго — скачивание там должно начаться сразу.
			const sent = send({ op: "pack", call: "install" });
			return sent
				.then((answer) => {
					if (!answer?.ok) throw failure(answer);
					return relayTranslator(send);
				})
				.finally(() => {
					onProgress = null;
				});
		},
		progress(loaded) {
			onProgress?.(loaded);
		},
	};
}

/**
 * Пакет кадра «любого сайта»: свой переводчик, а если его нет (чужой iframe) — переводчик
 * верхней страницы. Путь выбирается при `availability()`: runner спрашивает его первым.
 */
export function createWebPack(deps: {
	local: TranslatorPack;
	relay: TranslatorPack;
	/** Кадр — сама верхняя страница: просить некого. */
	top: boolean;
}): TranslatorPack {
	let chosen = deps.local;
	return {
		async availability(): Promise<PackAvailability> {
			const own = await deps.local.availability();
			if (own !== "unavailable" || deps.top) {
				chosen = deps.local;
				return own;
			}
			chosen = deps.relay;
			return deps.relay.availability();
		},
		install: (onProgress) => chosen.install(onProgress),
		open: () => chosen.open(),
	};
}

/** Сторона верхней страницы: держит свой переводчик Chrome и отвечает кадрам вкладки. */
export function createPackHost(
	pack: TranslatorPack,
	sendProgress: (to: number, loaded: number) => void,
): { handle(req: PackRequest): Promise<PackAnswer> } {
	let translator: Promise<Translator> | null = null;
	const opened = () => {
		translator ??= pack.open();
		return translator;
	};
	return {
		handle(req) {
			// `install` — первой строкой, без `await`: жест пользователя ещё жив.
			const installing =
				req.call === "install"
					? pack.install((loaded) => sendProgress(req.requester ?? 0, loaded))
					: null;
			if (installing) translator = installing;
			return (async (): Promise<PackAnswer> => {
				try {
					switch (req.call) {
						case "availability":
							return { ok: true, availability: await pack.availability() };
						case "open":
							await opened();
							return { ok: true };
						case "install":
							await installing;
							return { ok: true };
						case "translate": {
							const lines = req.lines ?? [];
							const t = await opened();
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
					if (req.call !== "availability") translator = null;
					return { ok: false, error: String(error) };
				}
			})();
		},
	};
}
