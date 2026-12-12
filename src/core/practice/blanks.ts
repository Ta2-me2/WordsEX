import { random, seedOf } from "../compare";
import { langKey } from "../dictionary";
import { functionWord } from "../function-words";
import type { LangCode } from "../languages";

// Уровни диктанта (F16): какие слова фразы — пустые клетки.

export type Level = "all" | "half" | "few";

const SHARE: Record<Exclude<Level, "all">, number> = { half: 0.5, few: 0.25 };

/** Номера пустых слов по возрастанию. Выбор постоянный для строки, сначала не служебные. */
export function blanks(
	words: readonly string[],
	level: Level,
	key: string,
	/** Из каких слов выбирать; доля — от них. */
	askable: readonly number[] = words.map((_, i) => i),
	/** Язык фразы (Я8a): служебные слова — его. */
	lang: LangCode = "en",
): number[] {
	if (level === "all") return [...askable];
	const count = Math.max(1, Math.round(askable.length * SHARE[level]));
	return askable
		.map((i) => ({
			i,
			minor: Number(
				functionWord(langKey(lang, words[i] ?? ""), lang) !== undefined,
			),
			order: random(seedOf(`${key}:${i}`))(),
		}))
		.sort((a, b) => a.minor - b.minor || a.order - b.order || a.i - b.i)
		.slice(0, count)
		.map(({ i }) => i)
		.sort((a, b) => a - b);
}
