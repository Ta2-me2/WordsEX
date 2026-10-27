// Покрытие словаря на субтитрах (этап 13b, SPEC §7 п. 6): какая доля слов реплик находит статью
// тем же поиском, что попап (F5). Числа (`10:15`, `1999`) словами не считаем.
import type { Cue } from "./cues";
import { tokenize } from "./cues";
import { dictKey } from "./dictionary";

export interface Coverage {
	/** Слов в репликах, с повторами. */
	tokens: number;
	found: number;
	/** Разных слов (по `dictKey`). */
	words: number;
	wordsFound: number;
	/** Ненайденные слова с частотой, частые сверху. */
	missing: [string, number][];
}

const HAS_LETTER = /\p{L}/u;

/** Частоты слов реплик по `dictKey`. */
export function wordCounts(cues: readonly Cue[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const cue of cues)
		for (const token of tokenize(cue.text)) {
			if (!HAS_LETTER.test(token.text)) continue;
			const word = dictKey(token.text);
			counts.set(word, (counts.get(word) ?? 0) + 1);
		}
	return counts;
}

/** Покрытие частот: `has` спрашивается по разу на слово. */
export async function coverage(
	counts: ReadonlyMap<string, number>,
	has: (word: string) => Promise<boolean>,
): Promise<Coverage> {
	const result: Coverage = {
		tokens: 0,
		found: 0,
		words: counts.size,
		wordsFound: 0,
		missing: [],
	};
	for (const [word, n] of counts) {
		result.tokens += n;
		if (await has(word)) {
			result.found += n;
			result.wordsFound++;
		} else result.missing.push([word, n]);
	}
	result.missing.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
	return result;
}

/** Частоты нескольких дорожек вместе: итог по тестовому набору. */
export function mergeCounts(
	all: readonly ReadonlyMap<string, number>[],
): Map<string, number> {
	const out = new Map<string, number>();
	for (const counts of all)
		for (const [word, n] of counts) out.set(word, (out.get(word) ?? 0) + n);
	return out;
}

export const percent = (part: number, total: number) =>
	total ? `${((part / total) * 100).toFixed(1)}%` : "—";

/** Отчёт для «Итогов спайков»: строка на дорожку, итог и ненайденные слова итога. */
export function coverageMarkdown(
	rows: readonly { title: string; coverage: Coverage }[],
	total: Coverage,
	top = 50,
): string {
	const line = (title: string, c: Coverage) =>
		`| ${title} | ${c.tokens} | ${percent(c.found, c.tokens)} | ${c.words} | ${percent(c.wordsFound, c.words)} |`;
	return [
		"| Дорожка | Слов | Найдено | Разных | Найдено разных |",
		"|---|---|---|---|---|",
		...rows.map((r) => line(r.title, r.coverage)),
		line("**Итого**", total),
		"",
		`Не найдены, частые сверху: ${total.missing
			.slice(0, top)
			.map(([w, n]) => `${w} ${n}`)
			.join(", ")}`,
	].join("\n");
}
