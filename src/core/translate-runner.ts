import {
	effect,
	type ReadonlySignal,
	type Signal,
	signal,
} from "@preact/signals";
import type { Cue } from "./cues";
import type { TranslationStore, Translator, TranslatorPack } from "./ports";
import {
	batchesOf,
	type CostEstimate,
	type CueTranslation,
	estimateCost,
	headOf,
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
	failed: number;
}

/**
 * Перевод дорожки (F4): сначала всё из кэша, потом недостающее пачками — от текущего момента
 * вперёд, потом назад, по `info.parallel` пачек сразу. Каждая пачка сразу пишется в кэш,
 * поэтому прерванный перевод продолжится с места.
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
	batchSize?: number;
}): Promise<TranslateResult> {
	const { translator, store, cues, signal } = deps;
	const head = headOf(deps.trackKey, translator.info);
	const result: TranslateResult = { cached: 0, translated: 0, failed: 0 };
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
		const known = Object.fromEntries(
			Object.entries(record.byCue).filter(([id]) => ids.has(id)),
		);
		result.cached = Object.keys(known).length;
		if (result.cached) deps.onCues(known);
	}
	// Пачки режутся по всей дорожке: при докачке границы те же, уходят только недостающие фразы.
	const missing = new Set(missingCues(cues, record).map((cue) => cue.id));
	const pending = batchesOf(cues, deps.batchSize).flatMap((all) => {
		const first = all[0];
		const last = all.at(-1);
		const todo = all.filter((cue) => missing.has(cue.id));
		return first && last && todo.length
			? [{ startMs: first.startMs, endMs: last.endMs, todo }]
			: [];
	});
	const prep = pending.length
		? await prepared(
				translator,
				store,
				head,
				record,
				cues,
				signal,
				deps.videoKey,
			)
		: undefined;

	const translateOne = async (batch: readonly Cue[]) => {
		const first = batch[0];
		const last = batch.at(-1);
		if (!first || !last) return;
		try {
			const out = await translator.translateBatch(batch, signal, {
				...neighborsOf(cues, batch),
				prep,
				videoKey: deps.videoKey,
			});
			if (signal.aborted) return;
			const ids = new Set(batch.map((cue) => cue.id));
			const byCue: Record<string, CueTranslation> = {};
			for (const { id, ru, idioms } of out)
				if (ids.has(id) && ru.trim()) byCue[id] = { ru, idioms: idioms ?? [] };
			const done = Object.keys(byCue).length;
			result.translated += done;
			result.failed += batch.length - done;
			deps.onCues(byCue);
			await store
				.putTranslated(head, byCue, {
					range: [first.id, last.id],
					status: "done",
				})
				.catch((error: unknown) =>
					console.warn("[Words EX] перевод не сохранился", error),
				);
		} catch (error) {
			if (signal.aborted) return;
			// Отказы и повторы — этап 9. Пока пропускаем пачку и идём дальше.
			console.warn("[Words EX] пачка не переведена", error);
			result.failed += batch.length;
			deps.onError?.(error);
		}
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
	await Promise.all(Array.from({ length: parallel }, worker));
	return result;
}

/**
 * Подготовка дорожки (F4, шаг 1): из кэша или одним запросом. Не вышло — переводим без неё
 * и в кэш ничего не пишем: при следующем открытии попробуем снова.
 */
async function prepared(
	translator: Translator,
	store: TranslationStore,
	head: TranslationHead,
	record: TranslationRecord | null,
	cues: readonly Cue[],
	signal: AbortSignal,
	videoKey: string | undefined,
): Promise<Prep | undefined> {
	if (!translator.prepare) return undefined;
	if (record?.synopsis !== undefined)
		return {
			glossary: record.glossary ?? [],
			characters: record.characters ?? [],
			synopsis: record.synopsis,
		};
	try {
		const prep = await translator.prepare(cues, signal, { videoKey });
		if (signal.aborted) return undefined;
		await store
			.putPrepared(head, prep)
			.catch((error: unknown) =>
				console.warn("[Words EX] подготовка не сохранилась", error),
			);
		return prep;
	} catch (error) {
		if (!signal.aborted)
			console.warn("[Words EX] подготовка не удалась", error);
		return undefined;
	}
}

/**
 * Что с переводчиком: проверяем, нужен жест или ключ, качается, готов, ждёт ответа
 * о платном переводе. `by` — облачный провайдер.
 */
export type PackState =
	| { kind: Exclude<PackKind, "downloading" | "ready" | "confirm"> }
	| { kind: "downloading"; progress: number }
	| { kind: "ready"; by?: string }
	| { kind: "confirm"; by: string; cost: CostEstimate };

/**
 * Переводчик из настроек (F12): ещё читаем; Chrome без ключа; Claude без ключа; Claude.
 * `confirm` — спрашивать перед платным переводом новой дорожки (F4 «Подтверждение»).
 */
export type TranslatorChoice =
	| { kind: "loading" }
	| { kind: "pack" }
	| { kind: "needs-key" }
	| { kind: "cloud"; translator: Translator; confirm?: boolean };

export interface TranslationControl {
	status: Signal<PackState>;
	/** Переводы дорожки по id фразы: их показывает оверлей. */
	translations: Signal<ReadonlyMap<string, CueTranslation>>;
	/** Дорожка для перевода; `null` — нет дорожки, выключено или сменилось видео. */
	setTrack(
		track: { trackKey: string; videoKey?: string; cues: readonly Cue[] } | null,
	): void;
	/** Клик по кнопке Words EX: если пакет надо скачать, качаем сейчас — пока есть жест. */
	gesture(): void;
	/**
	 * Ответ на вопрос о платном переводе дорожки: да — облачный провайдер, нет — Chrome.
	 * Ответ — клик, то есть жест: при «нет» пакет Chrome качается сразу.
	 */
	answer(yes: boolean): void;
}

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
}): TranslationControl {
	const { pack, store } = deps;
	const status = signal<PackState>({ kind: "checking" });
	const translations = signal<ReadonlyMap<string, CueTranslation>>(new Map());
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
		void translateTrack({
			translator,
			store,
			trackKey: current.trackKey,
			videoKey: wanted.videoKey,
			cues: wanted.cues,
			signal: current.abort.signal,
			position: deps.position,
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
		}).then(({ cached, translated, failed }) => {
			if (job !== current) return;
			job = null;
			const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
			console.info(
				`[Words EX] перевод ${current.trackKey}: из кэша ${cached}, переведено ${translated}` +
					(failed ? `, не переведено ${failed}` : "") +
					`, за ${seconds} с`,
			);
		});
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
		if (choice.kind === "loading") status.value = { kind: "checking" };
		else if (choice.kind === "pack") {
			next = packTranslator;
			usingPack = true;
			status.value = packState;
		} else if (choice.kind === "needs-key")
			status.value = { kind: "needs-key" };
		else if (badKey) status.value = { kind: "bad-key" };
		else {
			const cloud = choice.translator;
			const by = cloud.info.label ?? cloud.info.provider;
			const state = gateFor(cloud, choice.confirm ?? false);
			if (state === "yes") {
				next = cloud;
				status.value = { kind: "ready", by };
			} else if (state === "no") {
				next = packTranslator;
				usingPack = true;
				status.value = packState;
			} else if (state === "ask")
				status.value = {
					kind: "confirm",
					by,
					cost: estimateCost(wanted?.cues.length ?? 0, cloud.info.price),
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

	const gesture = () => {
		if (!usingPack || packState.kind !== "needs-download" || installing) return;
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
		setTrack(track) {
			if (track?.trackKey !== wanted?.trackKey) translations.value = new Map();
			wanted = track;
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
