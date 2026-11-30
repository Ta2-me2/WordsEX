import { random, seedOf } from "../compare";
import { dictKey } from "../dictionary";
import { functionWord } from "../function-words";

// Уровни диктанта (F16): какие слова фразы — пустые клетки.

export type Level = "all" | "half" | "few";

const SHARE: Record<Exclude<Level, "all">, number> = { half: 0.5, few: 0.25 };

/** Номера пустых слов по возрастанию. Выбор постоянный для строки, сначала не служебные. */
export function blanks(
	words: readonly string[],
	level: Level,
	key: string,
): number[] {
	if (level === "all") return words.map((_, i) => i);
	const count = Math.max(1, Math.round(words.length * SHARE[level]));
	return words
		.map((word, i) => ({
			i,
			minor: Number(functionWord(dictKey(word)) !== undefined),
			order: random(seedOf(`${key}:${i}`))(),
		}))
		.sort((a, b) => a.minor - b.minor || a.order - b.order || a.i - b.i)
		.slice(0, count)
		.map(({ i }) => i)
		.sort((a, b) => a - b);
}
