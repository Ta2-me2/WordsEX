import {
	computed,
	effect,
	type ReadonlySignal,
	type Signal,
	signal,
} from "@preact/signals";
import {
	type AsrWord,
	coveredByLlm,
	llmPhrases,
	phrasesOf,
	wordRange,
} from "./asr";
import type { Cue } from "./cues";
import { type LangCode, langOfTrackKey } from "./languages";
import type { TranslationStore, Translator, TranslatorPack } from "./ports";
import { classify, type RetryOptions, sleep, withRetry } from "./retry";
import {
	type BatchOutcome,
	batchesOf,
	type CostEstimate,
	type CueTranslation,
	cueUnits,
	cueWeight,
	estimateCost,
	type FallbackReason,
	headOf,
	isRetryable,
	missingCues,
	neighborsOf,
	type PackKind,
	type Prep,
	queueOrder,
	type TranslationHead,
	type TranslationRecord,
} from "./translation";

export interface TranslateResult {
	cached: number;
	translated: number;
	/** Переведено запасным провайдером (F4 «Отказ, лимит или ошибка»). */
	fallback: number;
	failed: number;
	/**
	 * Фраз, которые основной не перевёл из-за лимита, перегрузки или сети: у них запасной перевод
	 * или прежний из кэша. Их переводит следующий проход (`createTranslation`). Нет — поля нет.
	 */
	later?: number;
}

/** Повторы запросов: есть ли сеть и чем ждать (в тестах — подделка). */
type RetryDeps = Pick<RetryOptions, "online" | "sleep">;

/**
 * Перевод дорожки (F4): сначала всё из кэша, потом недостающее пачками — от текущего момента
 * вперёд, потом назад, по `info.parallel` пачек сразу. Каждая пачка сразу пишется в кэш,
 * поэтому прерванный перевод продолжится с места.
 *
 * Лимит и сбой сети — повторы с паузой (`withRetry`), перегрузка — без повторов, потом запасной
 * переводчик; отказ модели и невалидный ответ — сразу запасной. После такого сбоя проход основного
 * больше не зовёт: новые фразы сразу переводит запасной, уже переведённые остаются. Строки
 * запасного помечены причиной; «лимит/сеть» переводит заново следующий проход (`missingCues`).
 */
export async function translateTrack(deps: {
	translator: Translator;
	store: TranslationStore;
	trackKey: string;
	/** Чьи фразы: уходит переводчику для учёта токенов (`usage`). */
	videoKey?: string;
	cues: readonly Cue[];
	signal: AbortSignal;
	onCues: (byCue: Record<string, CueTranslation>) => void;
	/** Пачка не перевелась (не отмена): по ошибке видно, например, что ключ отвергнут. */
	onError?: (error: unknown) => void;
	/** Где сейчас видео, мс: с этого места очередь (F4). Без него — по порядку. */
	position?: () => number;
	/** Запасной переводчик (Chrome), если готов: на него уходят строки, которые не перевёл основной. */
	fallback?: () => Translator | null;
	retry?: RetryDeps;
	batchSize?: number;
}): Promise<TranslateResult> {
	const { translator, store, cues, signal } = deps;
	const head = headOf(deps.trackKey, translator.info);
	const result: TranslateResult = {
		cached: 0,
		translated: 0,
		fallback: 0,
		failed: 0,
	};
	// Основной подвёл лимитом, перегрузкой или сетью: в этом проходе его больше не зовём —
	// фразы не ждут его на каждой пачке. Вернётся — переведёт следующий проход.
	let stalled: "limit" | "network" | undefined;
	const retryOptions = (): RetryOptions => ({ ...deps.retry, signal });
	let record: TranslationRecord | null = null;
	try {
		record = await store.getTranslation(head.key);
	} catch (error) {
		// Кэш сломался — переводим всё заново.
		console.warn("[Words EX] кэш переводов недоступен", error);
	}
	if (signal.aborted) return result;
	if (record) {
		const ids = new Set(cues.map((cue) => cue.id));
		// Фразы нарезки LLM (`en`) — не эвристические, но тоже этой дорожки (этап 11b).
		const known = Object.fromEntries(
			Object.entries(record.byCue).filter(
				([id, t]) => ids.has(id) || (t.en && wordRange(id)),
			),
		);
		result.cached = Object.keys(known).length;
		if (result.cached) deps.onCues(known);
	}
	// Пачки режутся по всей дорожке: при докачке границы те же, уходят только недостающие фразы.
	// Автосубтитры — по весу фраз: границы пачек — границы фраз, то есть паузы и предложения.
	const missing = new Set(missingCues(cues, record).map((cue) => cue.id));
	const retrying = cues.filter(
		(cue) => missing.has(cue.id) && isRetryable(record?.byCue[cue.id]),
	).length;
	if (retrying)
		console.info(
			`[Words EX] перевод ${deps.trackKey}: запасных строк ${retrying} — переводим заново`,
		);
	const spans = batchesOf(cues, deps.batchSize, cueWeight).flatMap((all) => {
		const first = all[0];
		const last = all.at(-1);
		const todo = all.filter((cue) => missing.has(cue.id));
		return first && last
			? [{ startMs: first.startMs, endMs: last.endMs, todo }]
			: [];
	});
	const pending = spans.filter((span) => span.todo.length);
	let prep: Prep | undefined;
	if (pending.length) {
		const prepTry = await prepared(
			translator,
			store,
			head,
			record,
			cues,
			retryOptions(),
			deps.videoKey,
		);
		prep = prepTry.prep;
		stalled = prepTry.degraded;
	}
	const later = (n: number) => {
		result.later = (result.later ?? 0) + n;
	};

	const translateOne = async (batch: readonly Cue[]) => {
		const first = batch[0];
		const last = batch.at(-1);
		if (!first || !last) return;
		let outcome: BatchOutcome | null = null;
		// Фразы без перевода основного и почему.
		const failed = new Map<string, FallbackReason>();
		if (stalled) {
			// Фразе с прежним переводом (запасным из кэша) нового запасного не нужно.
			later(batch.length);
			const fresh = batch.filter((cue) => !record?.byCue[cue.id]);
			if (!fresh.length) return;
			for (const cue of fresh) failed.set(cue.id, stalled);
		} else
			try {
				outcome = await withRetry(
					() =>
						translator.translateBatch(batch, signal, {
							...neighborsOf(cues, batch),
							prep,
							videoKey: deps.videoKey,
						}),
					retryOptions(),
				);
			} catch (error) {
				if (signal.aborted) return;
				const trouble = classify(error);
				console.warn("[Words EX] пачка не переведена", error);
				deps.onError?.(error);
				// Ключ отвергнут — не прячем это запасным переводом: вкладка покажет «ключ не подошёл».
				if (trouble === "bad-key") {
					result.failed += batch.length;
					return;
				}
				if (trouble === "limit" || trouble === "network") {
					stalled = trouble;
					later(batch.length);
				}
				for (const cue of batch) failed.set(cue.id, trouble);
			}
		if (signal.aborted) return;
		const ids = new Set(batch.map((cue) => cue.id));
		// Автосубтитры: модель режет пачку на свои фразы — их id лежат внутри её слов (этап 11b).
		const span = [wordRange(first.id)?.[0], wordRange(last.id)?.[1]];
		const inSpan = (id: string) => {
			const range = wordRange(id);
			const [from, to] = span;
			return (
				!!range &&
				from !== undefined &&
				to !== undefined &&
				range[0] >= from &&
				range[1] <= to
			);
		};
		const byCue: Record<string, CueTranslation> = {};
		if (outcome) {
			for (const { id, ru, idioms, en } of outcome.items)
				if ((ids.has(id) || (en && inSpan(id))) && ru.trim())
					byCue[id] = { ru, idioms: idioms ?? [], ...(en && { en }) };
			for (const { id, reason } of outcome.failed ?? [])
				if (ids.has(id) && !byCue[id]) {
					failed.set(id, reason);
					// Облако подвело посреди деления пачки: эти фразы — следующему проходу.
					if (reason === "limit" || reason === "network") later(1);
				}
			// Ни перевода, ни причины — ответ не про эту фразу. Фразу, которую заменила
			// нарезка LLM, переводить не нужно.
			const covered = coveredByLlm(batch, llmPhrases(Object.entries(byCue)));
			for (const id of ids)
				if (!byCue[id] && !failed.has(id) && !covered.has(id))
					failed.set(id, "invalid");
		}
		result.translated += Object.keys(byCue).length;
		const spare = deps.fallback?.();
		if (failed.size && spare) {
			const rest = batch.filter((cue) => failed.has(cue.id));
			try {
				const out = await spare.translateBatch(rest, signal);
				if (signal.aborted) return;
				for (const { id, ru } of out.items) {
					const reason = failed.get(id);
					if (reason && ru.trim()) {
						byCue[id] = { ru, idioms: [], fallback: reason };
						failed.delete(id);
						result.fallback++;
					}
				}
			} catch (error) {
				if (signal.aborted) return;
				console.warn("[Words EX] запасной перевод не удался", error);
			}
		}
		result.failed += failed.size;
		if (!outcome && !Object.keys(byCue).length) return;
		deps.onCues(byCue);
		await store
			.putTranslated(head, byCue, {
				range: [first.id, last.id],
				status: "done",
			})
			.catch((error: unknown) =>
				console.warn("[Words EX] перевод не сохранился", error),
			);
	};

	// Очередь перестраивается сама: каждая следующая пачка выбирается от текущего момента.
	const worker = async () => {
		while (!signal.aborted) {
			const next = queueOrder(pending, deps.position?.() ?? 0)[0];
			if (next === undefined) return;
			const [batch] = pending.splice(next, 1);
			if (batch) await translateOne(batch.todo);
		}
	};
	const parallel = Math.max(1, translator.info.parallel ?? 1);
	// Пачка текущего места ещё не ушла, а все воркеры заняты (перемотка, пока пачки в полёте, —
	// живой Netflix, 27.10.2026): она уходит сразу, сверх `parallel`, но не больше одной лишней.
	// При одной пачке за раз (бесплатный Gemini) не спешим: у тарифа лимит в минуту, а пачка
	// отвечает за секунды.
	let rushed: Promise<void> | null = null;
	const rush = () => {
		if (rushed || signal.aborted || !deps.position) return;
		const at = queueOrder(spans, deps.position())[0];
		const span = at === undefined ? undefined : spans[at];
		const i = span ? pending.indexOf(span) : -1;
		if (!span || i < 0) return;
		pending.splice(i, 1);
		rushed = translateOne(span.todo).finally(() => {
			rushed = null;
		});
	};
	const timer =
		parallel > 1 && deps.position ? setInterval(rush, RUSH_MS) : undefined;
	try {
		await Promise.all(Array.from({ length: parallel }, worker));
		while (rushed) await rushed;
	} finally {
		clearInterval(timer);
	}
	return result;
}

/** Как часто смотреть, не ждёт ли пачка текущего места свободного воркера. */
export const RUSH_MS = 250;

/**
 * Паузы перед новыми проходами, пока облако занято (перегрузка, лимит, сеть): 15 с, 30 с, потом
 * раз в минуту, всего около получаса. Проход после сбоя шлёт один-два запроса, поэтому суточную
 * квоту бесплатного Gemini это не съест.
 */
export const RETRY_LATER_MS: readonly number[] = [
	15_000,
	30_000,
	...Array<number>(30).fill(60_000),
];

const SAMPLE_SIZE = 20;

// Dev-сборка: 20 случайных фраз автосубтитров с соседями — проверить нарезку на глаз.
function logSample(cues: readonly Cue[]) {
	const picked = new Set<number>();
	while (picked.size < Math.min(SAMPLE_SIZE, cues.length))
		picked.add(Math.floor(Math.random() * cues.length));
	const time = (ms: number) =>
		`${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
	const lines = [...picked]
		.sort((a, b) => a - b)
		.map((i, n) => {
			const cue = cues[i];
			return `${n + 1}. ${time(cue?.startMs ?? 0)}  …${cues[i - 1]?.text.slice(-30) ?? ""} | ${cue?.text} | ${cues[i + 1]?.text.slice(0, 30) ?? ""}…`;
		});
	console.info(
		`[Words EX] ${picked.size} случайных фраз для проверки нарезки:\n${lines.join("\n")}`,
	);
}

/**
 * Подготовка дорожки (F4, шаг 1): из кэша или одним запросом с повторами. Не вышло — переводим
 * без неё и в кэш ничего не пишем: следующий проход попробует снова. `degraded` —
 * не вышло из-за лимита, перегрузки или сети: пачкам основного не ждать.
 */
async function prepared(
	translator: Translator,
	store: TranslationStore,
	head: TranslationHead,
	record: TranslationRecord | null,
	cues: readonly Cue[],
	retry: RetryOptions,
	videoKey: string | undefined,
): Promise<{ prep?: Prep; degraded?: "limit" | "network" }> {
	const { prepare } = translator;
	const signal = retry.signal;
	if (!prepare) return {};
	if (record?.synopsis !== undefined)
		return {
			prep: {
				glossary: record.glossary ?? [],
				characters: record.characters ?? [],
				synopsis: record.synopsis,
			},
		};
	try {
		const prep = await withRetry(
			() => prepare.call(translator, cues, signal, { videoKey }),
			retry,
		);
		if (signal?.aborted) return {};
		await store
			.putPrepared(head, prep)
			.catch((error: unknown) =>
				console.warn("[Words EX] подготовка не сохранилась", error),
			);
		return { prep };
	} catch (error) {
		if (signal?.aborted) return {};
		console.warn("[Words EX] подготовка не удалась", error);
		const trouble = classify(error);
		return trouble === "limit" || trouble === "network"
			? { degraded: trouble }
			: {};
	}
}

/**
 * Что с переводчиком: проверяем, нужен жест или ключ, качается, готов, ждёт ответа
 * о платном переводе. `by` — облачный провайдер.
 */
export type PackState =
	| {
			kind: Exclude<
				PackKind,
				"downloading" | "ready" | "confirm" | "needs-key" | "bad-key" | "later"
			>;
	  }
	| {
			kind: "needs-key" | "bad-key";
			vendor?: string;
			/** Провайдер не настроен (Custom API без адреса или модели, 27i): «настройте», а не «ключ». */
			setup?: true;
	  }
	| { kind: "downloading"; progress: number }
	/**
	 * Дорожка не на английском (Я2a): перевод с этого языка придёт с Я3–Я4a. До того не
	 * переводим вовсе — плохой перевод лёг бы в кэш дорожки.
	 */
	| { kind: "later"; lang: LangCode }
	| { kind: "ready"; by?: string; name?: string }
	| {
			kind: "confirm";
			by: string;
			cost: CostEstimate;
			/** Значения по-английски (27h): бесплатного Chrome нет — только «да» или выключить. */
			noFree?: true;
	  };

/**
 * Переводчик из настроек (F12): ещё читаем; Chrome без ключа; Claude без ключа; Claude.
 * `confirm` — спрашивать перед платным переводом новой дорожки (F4 «Подтверждение»).
 */
export type TranslatorChoice =
	| { kind: "loading" }
	| { kind: "pack" }
	| { kind: "needs-key"; vendor?: string; setup?: true }
	| { kind: "cloud"; translator: Translator; confirm?: boolean };

export interface TranslationControl {
	status: Signal<PackState>;
	/** Переводы дорожки по id фразы: их показывает оверлей. */
	translations: Signal<ReadonlyMap<string, CueTranslation>>;
	/** Доля переведённых фраз дорожки, 0…1, как «X из N» в панели; нет дорожки — `null`. */
	progress: ReadonlySignal<number | null>;
	/** Дорожка для перевода; `null` — нет дорожки, выключено или сменилось видео. */
	setTrack(
		track: {
			trackKey: string;
			videoKey?: string;
			cues: readonly Cue[];
			/** Поток слов автосубтитров: по нему в dev-сборке — выборка фраз для проверки. */
			words?: readonly AsrWord[];
		} | null,
	): void;
	/** Клик по кнопке Words EX: если пакет надо скачать, качаем сейчас — пока есть жест. */
	gesture(): void;
	/**
	 * Ответ на вопрос о платном переводе дорожки: да — облачный провайдер, нет — Chrome.
	 * Ответ — клик, то есть жест: при «нет» пакет Chrome качается сразу.
	 */
	answer(yes: boolean): void;
}

/** Язык дорожки, перевод с которого ещё не готов (Я2a): всё, кроме английского. */
function laterLang(trackKey: string | undefined): LangCode | null {
	const lang = langOfTrackKey(trackKey);
	return lang && lang !== "en" ? lang : null;
}

// Чей ключ — только если провайдер его назвал.
const vendorOf = (vendor: string | undefined) => (vendor ? { vendor } : {});

// Ключ отвергнут (HTTP 401): дальше пачки не шлём, пока ключ не сменят.
const isBadKey = (error: unknown) =>
	(error as { status?: unknown } | null)?.status === 401;

/** Платный перевод дорожки: проверяем кэш, спрашиваем, да, нет. */
type Gate = "checking" | "ask" | "yes" | "no";

/**
 * Перевод на вкладке: один переводчик, одна дорожка, перевод в фоне (F4, F14).
 * Переводчик — из `choice` (настройки, меняются на лету); без него — встроенный Chrome.
 * Платный переводит новую дорожку только после «да»; до ответа не переводит никто.
 */
export function createTranslation(deps: {
	pack: TranslatorPack;
	store: TranslationStore;
	choice?: ReadonlySignal<TranslatorChoice>;
	/** Где сейчас видео, мс: с этого места очередь пачек. */
	position?: () => number;
	/** Есть ли сеть и чем ждать между повторами: в контент-скрипте — `navigator.onLine`. */
	retry?: RetryDeps;
	/** Размер пачки; задаёт только сборка E2E. */
	batchSize?: number;
}): TranslationControl {
	const { pack, store } = deps;
	const status = signal<PackState>({ kind: "checking" });
	const translations = signal<ReadonlyMap<string, CueTranslation>>(new Map());
	const total = signal(0);
	const progress = computed(() =>
		total.value ? Math.min(1, translations.value.size / total.value) : null,
	);
	let packState: PackState = { kind: "checking" };
	let packTranslator: Translator | null = null;
	let choice: TranslatorChoice = deps.choice?.peek() ?? { kind: "pack" };
	let badKey = false;
	let translator: Translator | null = null;
	let usingPack = false;
	let wanted: {
		trackKey: string;
		videoKey?: string;
		cues: readonly Cue[];
		words?: readonly AsrWord[];
	} | null = null;
	let job: { trackKey: string; abort: AbortController } | null = null;
	let installing = false;
	// Ответ держится для одной дорожки: следующая серия спрашивает заново.
	let gate: { trackKey: string; state: Gate } | null = null;

	const stop = () => {
		job?.abort.abort();
		job = null;
	};

	const start = () => {
		if (!wanted || !translator || job?.trackKey === wanted.trackKey) return;
		stop();
		const current = {
			trackKey: wanted.trackKey,
			abort: new AbortController(),
		};
		job = current;
		const startedAt = Date.now();
		const { cues: heuristic, words } = wanted;
		const target = wanted;
		const cloud = translator;
		let round = 0;
		const pass = () =>
			translateTrack({
				translator: cloud,
				store,
				trackKey: current.trackKey,
				videoKey: target.videoKey,
				cues: target.cues,
				signal: current.abort.signal,
				position: deps.position,
				retry: deps.retry,
				batchSize: deps.batchSize,
				// Запасной — Chrome, если пакет готов; берём на каждой пачке: пакет могли докачать.
				// По-английски Chrome не переводит (27h): запасного нет.
				fallback:
					usingPack || cloud?.info.lang === "en"
						? undefined
						: () => packTranslator,
				onCues: (byCue) => {
					const next = new Map(translations.peek());
					for (const [id, t] of Object.entries(byCue)) next.set(id, t);
					translations.value = next;
				},
				onError: (error) => {
					if (job !== current || !isBadKey(error)) return;
					badKey = true;
					refresh();
				},
			}).then(({ cached, translated, fallback, failed, later }) => {
				if (job !== current) return;
				const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
				console.info(
					`[Words EX] перевод ${current.trackKey}: из кэша ${cached}, переведено ${translated}` +
						(fallback ? `, запасной ${fallback}` : "") +
						(failed ? `, не переведено ${failed}` : "") +
						`, за ${seconds} с`,
				);
				// Облако занято или сети нет: строки уже перевёл запасной, облако пробуем снова,
				// пока дорожка открыта. Перевод заменится на экране сам.
				const wait = RETRY_LATER_MS[round];
				if (later && cloud.info.kind === "cloud" && wait !== undefined) {
					round++;
					console.info(
						`[Words EX] ${later} фраз переведёт ${cloud.info.name ?? cloud.info.provider} позже: повтор через ${wait / 1000} с`,
					);
					(deps.retry?.sleep ?? sleep)(wait, current.abort.signal).then(
						() => {
							if (job === current) void pass();
						},
						() => {},
					);
					return;
				}
				job = null;
				// Критерий этапа 11: ≥ 90% из 20 случайных фраз не рвут предложение посередине.
				if (import.meta.env.DEV && words)
					logSample(
						phrasesOf(heuristic, words, llmPhrases(translations.peek())),
					);
			});
		void pass();
	};

	// Можно ли платному переводить эту дорожку. Claude уже переводил её — докачка не спрашивает.
	const gateFor = (cloud: Translator, confirm: boolean): Gate => {
		if (!confirm || !wanted) return "yes";
		if (gate?.trackKey !== wanted.trackKey) {
			const trackKey = wanted.trackKey;
			const checking = { trackKey, state: "checking" as Gate };
			gate = checking;
			store
				.getTranslation(headOf(trackKey, cloud.info).key)
				.catch(() => null)
				.then((record) => {
					if (gate !== checking || checking.state !== "checking") return;
					checking.state = record ? "yes" : "ask";
					refresh();
				});
		}
		return gate.state;
	};

	// Кто переводит сейчас и что показать в меню. Сменился переводчик — другой кэш: переводим заново.
	const refresh = () => {
		let next: Translator | null = null;
		usingPack = false;
		const later = laterLang(wanted?.trackKey);
		if (later) status.value = { kind: "later", lang: later };
		else if (choice.kind === "loading") status.value = { kind: "checking" };
		else if (choice.kind === "pack") {
			next = packTranslator;
			usingPack = true;
			status.value = packState;
		} else if (choice.kind === "needs-key")
			status.value = {
				kind: "needs-key",
				...vendorOf(choice.vendor),
				...(choice.setup && { setup: true as const }),
			};
		else if (badKey)
			status.value = {
				kind: "bad-key",
				...vendorOf(choice.translator.info.vendor),
			};
		else {
			const cloud = choice.translator;
			const by = cloud.info.label ?? cloud.info.provider;
			const state = gateFor(cloud, choice.confirm ?? false);
			if (state === "yes") {
				next = cloud;
				status.value = {
					kind: "ready",
					by,
					...(cloud.info.name && { name: cloud.info.name }),
				};
			} else if (state === "no" && cloud.info.lang !== "en") {
				next = packTranslator;
				usingPack = true;
				status.value = packState;
			} else if (state === "ask" || state === "no")
				status.value = {
					kind: "confirm",
					by,
					cost: estimateCost(cueUnits(wanted?.cues ?? []), cloud.info.price),
					...(cloud.info.lang === "en" && { noFree: true as const }),
				};
			else status.value = { kind: "checking" };
		}
		if (next !== translator) {
			stop();
			translator = next;
			translations.value = new Map();
		}
		start();
	};

	const setPack = (state: PackState, t?: Translator) => {
		packState = state;
		if (t) packTranslator = t;
		refresh();
	};

	// Пакет Chrome качается по клику, когда переводит Chrome, и когда переводит облачный —
	// для запасного перевода (решение 26.10.2026). Без ключа и до ответа о цене — не качаем.
	const gesture = () => {
		if (!usingPack && !translator) return;
		if (packState.kind !== "needs-download" || installing) return;
		installing = true;
		setPack({ kind: "downloading", progress: 0 });
		pack
			.install((loaded) => {
				setPack({ kind: "downloading", progress: loaded });
			})
			.then(
				(t) => {
					console.info("[Words EX] переводчик: пакет скачан");
					setPack({ kind: "ready" }, t);
				},
				(error: unknown) => {
					console.warn("[Words EX] пакет перевода не скачался", error);
					setPack({ kind: "needs-download" });
				},
			)
			.finally(() => {
				installing = false;
			});
	};

	pack.availability().then(async (availability) => {
		console.info(`[Words EX] переводчик: ${availability}`);
		if (availability === "available") {
			try {
				setPack({ kind: "ready" }, await pack.open());
			} catch (error) {
				console.warn("[Words EX] переводчик не открылся", error);
				setPack({ kind: "unavailable" });
			}
		} else if (availability === "unavailable") setPack({ kind: "unavailable" });
		// «Качается» в другой вкладке — эта всё равно ждёт своего жеста: без него `create` не пустят.
		else setPack({ kind: "needs-download" });
	});

	if (deps.choice)
		effect(() => {
			const next = deps.choice?.value;
			if (!next || next === choice) return;
			choice = next;
			// Новый ключ или провайдер — пробуем снова.
			badKey = false;
			refresh();
		});
	refresh();

	return {
		status,
		translations,
		progress,
		setTrack(track) {
			if (track?.trackKey !== wanted?.trackKey) translations.value = new Map();
			wanted = track;
			total.value = track?.cues.length ?? 0;
			if (!track) stop();
			refresh();
		},
		gesture,
		answer(yes) {
			if (!wanted || gate?.trackKey !== wanted.trackKey || gate.state !== "ask")
				return;
			gate.state = yes ? "yes" : "no";
			console.info(
				`[Words EX] платный перевод ${wanted.trackKey}: ${yes ? "да" : "нет"}`,
			);
			refresh();
			if (!yes) gesture();
		},
	};
}
