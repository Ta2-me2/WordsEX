import { type Signal, signal } from "@preact/signals";
import type { Cue } from "./cues";
import type { TranslationStore, Translator, TranslatorPack } from "./ports";
import {
	batchesOf,
	type CueTranslation,
	headOf,
	missingCues,
	type TranslationRecord,
} from "./translation";

export interface TranslateResult {
	cached: number;
	translated: number;
	failed: number;
}

/**
 * Перевод дорожки (F4): сначала всё из кэша, потом недостающее пачками по порядку.
 * Каждая пачка сразу пишется в кэш, поэтому прерванный перевод продолжится с места.
 */
export async function translateTrack(deps: {
	translator: Translator;
	store: TranslationStore;
	trackKey: string;
	cues: readonly Cue[];
	signal: AbortSignal;
	onCues: (byCue: Record<string, CueTranslation>) => void;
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
	for (const batch of batchesOf(missingCues(cues, record), deps.batchSize)) {
		if (signal.aborted) break;
		const first = batch[0];
		const last = batch.at(-1);
		if (!first || !last) continue;
		try {
			const out = await translator.translateBatch(batch, signal);
			if (signal.aborted) break;
			const ids = new Set(batch.map((cue) => cue.id));
			const byCue: Record<string, CueTranslation> = {};
			for (const { id, ru } of out)
				if (ids.has(id) && ru.trim()) byCue[id] = { ru, idioms: [] };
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
			if (signal.aborted) break;
			// Отказы и повторы — этап 9. Пока пропускаем пачку и идём дальше.
			console.warn("[Words EX] пачка не переведена", error);
			result.failed += batch.length;
		}
	}
	return result;
}

/** Что с переводчиком без ключа: проверяем, нужен жест для скачивания, качается, готов. */
export type PackState =
	| { kind: "checking" }
	| { kind: "unavailable" }
	| { kind: "needs-download" }
	| { kind: "downloading"; progress: number }
	| { kind: "ready" };

export interface TranslationControl {
	status: Signal<PackState>;
	/** Переводы показанной дорожки по id фразы; на этапе 6b их покажет оверлей. */
	translations: Signal<ReadonlyMap<string, CueTranslation>>;
	/** Дорожка для перевода; `null` — нет дорожки, выключено или сменилось видео. */
	setTrack(track: { trackKey: string; cues: readonly Cue[] } | null): void;
	/** Клик по кнопке Words EX: если пакет надо скачать, качаем сейчас — пока есть жест. */
	gesture(): void;
}

/** Перевод на вкладке: один переводчик, одна дорожка, перевод в фоне (F4, F14). */
export function createTranslation(deps: {
	pack: TranslatorPack;
	store: TranslationStore;
}): TranslationControl {
	const { pack, store } = deps;
	const status = signal<PackState>({ kind: "checking" });
	const translations = signal<ReadonlyMap<string, CueTranslation>>(new Map());
	let translator: Translator | null = null;
	let wanted: { trackKey: string; cues: readonly Cue[] } | null = null;
	let job: { trackKey: string; abort: AbortController } | null = null;
	let installing = false;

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
		void translateTrack({
			translator,
			store,
			trackKey: current.trackKey,
			cues: wanted.cues,
			signal: current.abort.signal,
			onCues: (byCue) => {
				const next = new Map(translations.peek());
				for (const [id, t] of Object.entries(byCue)) next.set(id, t);
				translations.value = next;
			},
		}).then(({ cached, translated, failed }) => {
			if (job !== current) return;
			job = null;
			console.info(
				`[Words EX] перевод ${current.trackKey}: из кэша ${cached}, переведено ${translated}` +
					(failed ? `, не переведено ${failed}` : ""),
			);
		});
	};

	const ready = (t: Translator) => {
		translator = t;
		status.value = { kind: "ready" };
		start();
	};

	pack.availability().then(async (availability) => {
		console.info(`[Words EX] переводчик: ${availability}`);
		if (availability === "available") {
			try {
				ready(await pack.open());
			} catch (error) {
				console.warn("[Words EX] переводчик не открылся", error);
				status.value = { kind: "unavailable" };
			}
		} else if (availability === "unavailable")
			status.value = { kind: "unavailable" };
		// «Качается» в другой вкладке — эта всё равно ждёт своего жеста: без него `create` не пустят.
		else status.value = { kind: "needs-download" };
	});

	return {
		status,
		translations,
		setTrack(track) {
			if (track?.trackKey !== wanted?.trackKey) translations.value = new Map();
			wanted = track;
			if (!track) stop();
			else start();
		},
		gesture() {
			if (status.peek().kind !== "needs-download" || installing) return;
			installing = true;
			status.value = { kind: "downloading", progress: 0 };
			pack
				.install((loaded) => {
					status.value = { kind: "downloading", progress: loaded };
				})
				.then(
					(t) => {
						console.info("[Words EX] переводчик: пакет скачан");
						ready(t);
					},
					(error: unknown) => {
						console.warn("[Words EX] пакет перевода не скачался", error);
						status.value = { kind: "needs-download" };
					},
				)
				.finally(() => {
					installing = false;
				});
		},
	};
}
