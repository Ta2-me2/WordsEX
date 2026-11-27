import { type Token, tokenize } from "./cues";
import type { Idiom } from "./translation";

// Идиомы от LLM в оверлее (F2, F5, этап 16): отрезки подчёркивания и выражение для попапа.

/** Отрезок подчёркивания идиомы в тексте реплики: смещения `[start, end)` и номер идиомы в списке. */
export interface IdiomSegment {
	idiom: number;
	start: number;
	end: number;
}

/**
 * Идиомы → отрезки подчёркивания. Идиома идёт одним отрезком от первого до последнего слова,
 * вместе с разрывающими: «pull it off». Рвут отрезок только перенос строки и токен, который уже
 * взяла идиома раньше по списку: второй раз он не берётся. Номер вне реплики пропускается.
 * Отрезки идут по порядку `start`.
 */
export function idiomSegments(
	text: string,
	idioms: readonly Idiom[],
	/** Слова текста с номерами; нет — `tokenize(text)` (реплика как есть, 27k, даёт свои). */
	tokens: readonly Token[] = tokenize(text),
): IdiomSegment[] {
	const claimed = new Set<number>();
	const out: IdiomSegment[] = [];
	idioms.forEach((idiom, k) => {
		const inCue = idiom.tokens.filter((n) => tokens[n]);
		const own = idiomSpan({ ...idiom, tokens: inCue }).filter(
			(n) => !claimed.has(n),
		);
		for (const n of own) claimed.add(n);
		let run: number[] = [];
		const flush = () => {
			const first = tokens[run[0] ?? -1];
			const last = tokens[run.at(-1) ?? -1];
			if (first && last)
				out.push({ idiom: k, start: first.start, end: last.end });
			run = [];
		};
		for (const n of own) {
			const prev = run.at(-1);
			const before = prev === undefined ? undefined : tokens[prev];
			const next = tokens[n];
			const joined =
				before &&
				next &&
				prev === n - 1 &&
				!text.slice(before.end, next.start).includes("\n");
			if (run.length && !joined) flush();
			run.push(n);
		}
		if (run.length) flush();
	});
	return out.sort((a, b) => a.start - b.start);
}

/** Все слова выражения от первого до последнего, с разрывающими: для «pull it off» — pull, it, off. */
export function idiomSpan(idiom: Idiom): number[] {
	if (!idiom.tokens.length) return [];
	const from = Math.min(...idiom.tokens);
	const to = Math.max(...idiom.tokens);
	return Array.from({ length: to - from + 1 }, (_, k) => from + k);
}

/**
 * Идиома, к которой относится токен `i`: первая по списку, куда он попадает между первым и
 * последним словом — в том числе разрывающее слово («it» в «pull it off»). Нет — `null`.
 */
export function idiomAt(
	idioms: readonly Idiom[],
	i: number,
): { idiom: Idiom; index: number } | null {
	const index = idioms.findIndex((idiom) => idiomSpan(idiom).includes(i));
	const idiom = idioms[index];
	return idiom ? { idiom, index } : null;
}

/** Выражение как в реплике: от первого до последнего токена идиомы, с разрывающими словами («pull it off»). */
export function idiomText(text: string, idiom: Idiom): string {
	const tokens = tokenize(text);
	const own = idiom.tokens.filter((n) => tokens[n]).sort((a, b) => a - b);
	const first = tokens[own[0] ?? -1];
	const last = tokens[own.at(-1) ?? -1];
	return first && last ? text.slice(first.start, last.end) : idiom.expr;
}
