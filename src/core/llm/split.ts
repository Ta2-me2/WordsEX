import type { Cue } from "../cues";
import { classify } from "../retry";
import { type BatchFailure, type BatchItem, neighborsOf } from "../translation";
import type { Parsed } from "./parse";

/** Пачку не меньше этой больше не делим: дальше — запасной провайдер (этап 9). */
export const MIN_SPLIT = 5;

export interface SplitResult {
	items: BatchItem[];
	/**
	 * Фразы, которые так и не перевелись: отказ модели, невалидный ответ или сбой лимита/сети
	 * посреди деления (их переведёт следующий проход).
	 */
	failed: BatchFailure[];
}

type Ask = (
	cues: readonly Cue[],
	context: { before: readonly Cue[]; after: readonly Cue[] },
) => Promise<Parsed<BatchItem[]>>;

/**
 * Невалидный ответ: повтор той же пачки, потом пополам — и так до `MIN_SPLIT`. Отказ модели
 * (блокировка контента) не случаен: та же пачка получит тот же отказ, поэтому сразу пополам.
 * Половина получает соседей из исходной пачки и её контекста. Причина фразы без перевода —
 * по последнему ответу на неё.
 *
 * Ошибки сети и API до первого результата уходят выше: их повторяет ядро (`core/retry.ts`).
 * Ошибка лимита или сети посреди деления не выбрасывает уже полученное: переведённое
 * остаётся, остальные фразы — без перевода с причиной `limit`/`network`, и запросов в этой
 * пачке больше нет. Иначе повтор снова прошёл бы весь каскад отказов.
 */
export async function translateWithSplit(
	batch: readonly Cue[],
	context: { before: readonly Cue[]; after: readonly Cue[] },
	ask: Ask,
	signal?: AbortSignal,
): Promise<SplitResult> {
	const all = [...context.before, ...batch, ...context.after];
	const items: BatchItem[] = [];
	const failed: BatchFailure[] = [];
	// Облако подвело посреди деления: остальным фразам — эта причина без запросов.
	let broken: "limit" | "network" | undefined;

	const failAll = (cues: readonly Cue[], reason: BatchFailure["reason"]) => {
		for (const c of cues) failed.push({ id: c.id, reason });
	};

	const attempt = async (cues: readonly Cue[]): Promise<void> => {
		let reason: BatchFailure["reason"] = "invalid";
		for (let round = 0; round < 2; round++) {
			if (broken) return failAll(cues, broken);
			if (signal?.aborted) return failAll(cues, reason);
			let answer: Parsed<BatchItem[]>;
			try {
				answer = await ask(cues, neighborsOf(all, cues));
			} catch (error) {
				const trouble = classify(error);
				const progress = items.length > 0 || failed.length > 0;
				if (!progress || signal?.aborted || trouble === "bad-key") throw error;
				console.warn(
					`[Words EX] пачка из ${cues.length} не переведена посреди деления`,
					error,
				);
				if (trouble === "invalid") return failAll(cues, "invalid");
				broken = trouble;
				return failAll(cues, trouble);
			}
			if (answer.ok) {
				items.push(...answer.value);
				return;
			}
			reason = answer.refusal ? "refusal" : "invalid";
			console.warn(
				`[Words EX] ответ на пачку из ${cues.length} не годен: ${answer.reason}`,
			);
			if (answer.refusal) break;
		}
		if (cues.length <= MIN_SPLIT) return failAll(cues, reason);
		const mid = Math.ceil(cues.length / 2);
		await attempt(cues.slice(0, mid));
		await attempt(cues.slice(mid));
	};

	await attempt(batch);
	return { items, failed };
}
