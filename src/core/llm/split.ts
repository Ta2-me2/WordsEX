import type { Cue } from "../cues";
import { type BatchFailure, type BatchItem, neighborsOf } from "../translation";
import type { Parsed } from "./parse";

/** Пачку не меньше этой больше не делим: дальше — запасной провайдер (этап 9). */
export const MIN_SPLIT = 5;

export interface SplitResult {
	items: BatchItem[];
	/** Фразы, которые так и не перевелись: отказ модели или невалидный ответ. */
	failed: BatchFailure[];
}

type Ask = (
	cues: readonly Cue[],
	context: { before: readonly Cue[]; after: readonly Cue[] },
) => Promise<Parsed<BatchItem[]>>;

/**
 * Невалидный ответ или отказ (F4): повтор той же пачки, потом пополам — и так до `MIN_SPLIT`.
 * Половина получает соседей из исходной пачки и её контекста. Причина фразы без перевода —
 * по последнему ответу на неё. Ошибки сети и API не ловим: их повторяет ядро (`core/retry.ts`).
 */
export async function translateWithSplit(
	batch: readonly Cue[],
	context: { before: readonly Cue[]; after: readonly Cue[] },
	ask: Ask,
	signal?: AbortSignal,
): Promise<SplitResult> {
	const all = [...context.before, ...batch, ...context.after];

	const failAll = (
		cues: readonly Cue[],
		reason: BatchFailure["reason"],
	): SplitResult => ({
		items: [],
		failed: cues.map((c) => ({ id: c.id, reason })),
	});

	const attempt = async (cues: readonly Cue[]): Promise<SplitResult> => {
		let reason: BatchFailure["reason"] = "invalid";
		for (let round = 0; round < 2; round++) {
			if (signal?.aborted) return failAll(cues, reason);
			const answer = await ask(cues, neighborsOf(all, cues));
			if (answer.ok) return { items: answer.value, failed: [] };
			reason = answer.refusal ? "refusal" : "invalid";
			console.warn(
				`[Words EX] ответ на пачку из ${cues.length} не годен: ${answer.reason}`,
			);
		}
		if (cues.length <= MIN_SPLIT) return failAll(cues, reason);
		const mid = Math.ceil(cues.length / 2);
		const left = await attempt(cues.slice(0, mid));
		const right = await attempt(cues.slice(mid));
		return {
			items: [...left.items, ...right.items],
			failed: [...left.failed, ...right.failed],
		};
	};

	return attempt(batch);
}
