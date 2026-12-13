import { type Cue, joinWords, tokenize } from "./cues";

// Автосубтитры (F1): поток слов с метками времени и нарезка его на фразы. id фразы — диапазон
// индексов слов, поэтому перевод и отметки переживают перенарезку (этап 11).

/**
 * Слово потока ASR. Инвариант: `tokenize(text)` даёт ровно один токен — номер слова в потоке
 * совпадает с номером токена в тексте фразы (DECISIONS п. 100).
 */
export interface AsrWord {
	text: string;
	startMs: number;
	/** Конца слова в json3 нет: начало следующего, но не дальше `WORD_TAIL_MS`. */
	endMs: number;
	/** С этого слова говорит другой человек (`>>` в YouTube). */
	turn?: true;
}

/** Пауза, по которой режем поток без пунктуации (F1). */
export const PAUSE_MS = 600;
/**
 * Тишина, которая режет и поток с пунктуацией (Я10a, Н3): музыка или молчание между словами. Паузы
 * короче внутри предложения не режут — говорящий задумался.
 */
export const SILENCE_MS = 3000;
/** Типичная длина слова: пауза — шаг между началами слов минус она. */
export const WORD_MS = 250;
/** Сколько звучит последнее слово перед долгой паузой: фраза не обрывается на полуслове. */
export const WORD_TAIL_MS = 1000;
/** Потолок длины фразы: длинное предложение и монолог без пауз делятся (DECISIONS п. 101). */
export const MAX_WORDS = 18;
// Меньше стольких слов по краям длинную фразу не режем.
const MIN_SIDE = 3;
// Запятая — хорошее место реза длинного предложения: весит как столько мс паузы.
const COMMA_BONUS_MS = 600;
// Пунктуация есть, если конец предложения встречается хотя бы раз на столько слов.
const PUNCTUATED_EVERY = 50;

// Японские и китайские знаки — тоже концы (Я9a).
const SENTENCE_END = /[.?!…。？！]["'”’)」』）]*$/;
const CLAUSE_END = /[,;:—–、，；：]["'”’)」』）]*$/;

/** id фразы ASR: первое и последнее слово включительно. */
export const asrCueId = (from: number, to: number) => `${from}-${to}`;

/** Диапазон слов фразы ASR; у фраз от людей id — номер, тогда `null`. */
export function wordRange(id: string): [number, number] | null {
	const match = /^(\d+)-(\d+)$/.exec(id);
	if (!match) return null;
	const from = Number(match[1]);
	const to = Number(match[2]);
	return from <= to ? [from, to] : null;
}

/** Сколько слов во фразе ASR; у фразы от людей — `null`. */
export function wordCount(id: string): number | null {
	const range = wordRange(id);
	return range ? range[1] - range[0] + 1 : null;
}

/**
 * Эвристическая нарезка (F1), пока нет границ от LLM. У новых автосубтитров YouTube есть
 * пунктуация: тогда режем по концам предложений и тишине ≥ `SILENCE_MS`, иначе — по паузам
 * ≥ `PAUSE_MS`. Смена говорящего — граница всегда. Длиннее `MAX_WORDS` — делим по запятой или
 * самой длинной паузе.
 */
export function segmentWords(words: readonly AsrWord[]): Cue[] {
	const punctuated =
		words.filter((w) => SENTENCE_END.test(w.text)).length * PUNCTUATED_EVERY >=
		words.length;
	const cues: Cue[] = [];
	const emit = (from: number, to: number) => {
		const first = words[from];
		const last = words[to];
		if (!first || !last) return;
		cues.push({
			id: asrCueId(from, to),
			startMs: first.startMs,
			endMs: last.endMs,
			text: joinWords(words.slice(from, to + 1).map((w) => w.text)),
		});
	};
	const split = (from: number, to: number) => {
		if (to - from + 1 <= MAX_WORDS) return emit(from, to);
		let cut = from + MIN_SIDE - 1;
		let best = -1;
		for (let i = from + MIN_SIDE - 1; i <= to - MIN_SIDE; i++) {
			const score =
				gapAfter(words, i) +
				(CLAUSE_END.test(words[i]?.text ?? "") ? COMMA_BONUS_MS : 0);
			if (score > best) {
				best = score;
				cut = i;
			}
		}
		split(from, cut);
		split(cut + 1, to);
	};
	let from = 0;
	words.forEach((word, i) => {
		const next = words[i + 1];
		const end =
			!next ||
			next.turn ||
			gapAfter(words, i) - WORD_MS >= (punctuated ? SILENCE_MS : PAUSE_MS) ||
			(punctuated && SENTENCE_END.test(word.text));
		if (!end) return;
		split(from, i);
		from = i + 1;
	});
	return cues;
}

// Шаг от начала слова до начала следующего; у последнего — бесконечность.
function gapAfter(words: readonly AsrWord[], i: number): number {
	const word = words[i];
	const next = words[i + 1];
	return word && next ? next.startMs - word.startMs : Number.POSITIVE_INFINITY;
}

/** Пачка автосубтитров: у всех её фраз id — диапазоны слов. */
export const isAsrBatch = (cues: readonly Cue[]) =>
	cues.length > 0 && cues.every((cue) => wordRange(cue.id));

/** Потолок фразы LLM: дальше плашка выше трёх строк и закрывает кадр. Модель его превышает, режем сами. */
export const MAX_LLM_WORDS = 25;

/**
 * Фраза модели длиннее `MAX_LLM_WORDS` → части: режем ближе к середине, по запятой, если она есть
 * не дальше `MIN_SIDE` слов от края. Слово фразы — один токен (DECISIONS п. 100), поэтому номера
 * слов считаем по токенам. Не длиннее потолка — фраза как есть.
 */
export function splitLong(phrase: LlmPhrase): LlmPhrase[] {
	const { from, to, text } = phrase;
	const tokens = tokenize(text);
	if (tokens.length <= MAX_LLM_WORDS || tokens.length !== to - from + 1)
		return [phrase];
	const middle = (tokens.length - 1) / 2;
	const after = (i: number) =>
		text.slice(tokens[i]?.end ?? 0, tokens[i + 1]?.start ?? text.length);
	let cut = Math.floor(middle);
	let best = Number.POSITIVE_INFINITY;
	for (let i = MIN_SIDE - 1; i < tokens.length - MIN_SIDE; i++) {
		const distance = Math.abs(i - middle);
		if (distance < best && /[,;:—–]/.test(after(i))) {
			best = distance;
			cut = i;
		}
	}
	const next = tokens[cut + 1]?.start ?? text.length;
	return [
		{ from, to: from + cut, text: text.slice(0, next).trimEnd() },
		{ from: from + cut + 1, to, text: text.slice(next) },
	].flatMap(splitLong);
}

/** Части разрезанной фразы в ответе пачки: идут подряд, перевод один, вместе длиннее потолка. */
export function splitRuns<T extends { id: string; ru: string }>(
	items: readonly T[],
): T[][] {
	const runs: T[][] = [];
	for (const item of items) {
		const run = runs.at(-1);
		const before = run?.at(-1);
		const adjacent =
			before?.ru === item.ru &&
			(wordRange(before.id)?.[1] ?? -2) + 1 === wordRange(item.id)?.[0];
		if (run && adjacent) run.push(item);
		else runs.push([item]);
	}
	return runs.filter(
		(run) =>
			run.length > 1 &&
			run.reduce((n, item) => n + (wordCount(item.id) ?? 0), 0) > MAX_LLM_WORDS,
	);
}

/** Фраза нарезки LLM: диапазон слов и текст с пунктуацией (`en` в переводе, этап 11b). */
export interface LlmPhrase {
	from: number;
	to: number;
	text: string;
}

/** Фразы нарезки LLM из переводов: у них есть `en`, id — диапазон. По порядку слов. */
export function llmPhrases(
	translations: Iterable<readonly [string, { en?: string }]>,
): LlmPhrase[] {
	const out: LlmPhrase[] = [];
	for (const [id, t] of translations) {
		const range = wordRange(id);
		if (range && t.en) out.push({ from: range[0], to: range[1], text: t.en });
	}
	return out.sort((a, b) => a.from - b.from);
}

/**
 * Какие эвристические фразы заменяет нарезка LLM. Замена — цепочка фраз LLM подряд, от начала
 * эвристической фразы до конца той же или более поздней: пачки режутся по границам эвристики,
 * поэтому фраза LLM может склеить соседние эвристические, но не начаться посреди них и не перейти
 * тишину ≥ `SILENCE_MS` между ними (Я10a). Цепочка без такой границы не применяется. Возвращает замены по индексу первой эвристической.
 */
export function llmRuns(
	heuristic: readonly Cue[],
	phrases: readonly LlmPhrase[],
): Map<number, { phrases: LlmPhrase[]; last: number }> {
	const byStart = new Map(phrases.map((p) => [p.from, p]));
	const endAt = new Map<number, number>();
	heuristic.forEach((cue, i) => {
		const range = wordRange(cue.id);
		if (range) endAt.set(range[1], i);
	});
	// Конец эвристической фразы перед тишиной (Я10a, Н3): фраза LLM через неё не склеивает.
	// Конец последнего слова — не дальше `WORD_TAIL_MS` от его начала, отсюда порог.
	const silentAfter = new Set<number>();
	heuristic.forEach((cue, i) => {
		const next = heuristic[i + 1];
		const range = wordRange(cue.id);
		if (
			range &&
			next &&
			next.startMs - cue.endMs >= SILENCE_MS + WORD_MS - WORD_TAIL_MS
		)
			silentAfter.add(range[1]);
	});
	const crossesSilence = (p: LlmPhrase) =>
		[...silentAfter].some((w) => p.from <= w && w < p.to);
	const runs = new Map<number, { phrases: LlmPhrase[]; last: number }>();
	for (let i = 0; i < heuristic.length; ) {
		const range = wordRange(heuristic[i]?.id ?? "");
		const chain: LlmPhrase[] = [];
		let best: { phrases: LlmPhrase[]; last: number } | null = null;
		let phrase = range ? byStart.get(range[0]) : undefined;
		while (phrase && !crossesSilence(phrase)) {
			chain.push(phrase);
			const last = endAt.get(phrase.to);
			if (last !== undefined && last >= i) best = { phrases: [...chain], last };
			phrase = byStart.get(phrase.to + 1);
		}
		if (best) {
			runs.set(i, best);
			i = best.last + 1;
		} else i++;
	}
	return runs;
}

/** Id эвристических фраз, которые заменила нарезка LLM: их переводить уже не надо. */
export function coveredByLlm(
	heuristic: readonly Cue[],
	phrases: readonly LlmPhrase[],
): Set<string> {
	const covered = new Set<string>();
	for (const [first, run] of llmRuns(heuristic, phrases))
		for (let i = first; i <= run.last; i++) covered.add(heuristic[i]?.id ?? "");
	return covered;
}

/**
 * Видимая нарезка автосубтитров (F1): эвристика, где нарезка LLM есть, заменена её фразами.
 * Тайминги — из меток слов, текст — с пунктуацией LLM.
 */
export function phrasesOf(
	heuristic: readonly Cue[],
	words: readonly AsrWord[],
	phrases: readonly LlmPhrase[],
): Cue[] {
	const runs = llmRuns(heuristic, phrases);
	const out: Cue[] = [];
	for (let i = 0; i < heuristic.length; i++) {
		const run = runs.get(i);
		const cue = heuristic[i];
		if (!run) {
			if (cue) out.push(cue);
			continue;
		}
		for (const p of run.phrases)
			out.push({
				id: asrCueId(p.from, p.to),
				startMs: words[p.from]?.startMs ?? cue?.startMs ?? 0,
				endMs: words[p.to]?.endMs ?? cue?.endMs ?? 0,
				text: p.text,
			});
		i = run.last;
	}
	return out;
}

/**
 * Куда переехала отметка после перенарезки (F1): фраза, которая больше всех перекрывает её время,
 * при равенстве — та, где начало отметки. Нет перекрытия — `null`.
 */
export function relocate(
	mark: { startMs: number; endMs: number },
	cues: readonly Cue[],
): string | null {
	let best: Cue | null = null;
	let bestOverlap = 0;
	for (const cue of cues) {
		const overlap =
			Math.min(mark.endMs, cue.endMs) - Math.max(mark.startMs, cue.startMs);
		const holdsStart = cue.startMs <= mark.startMs && mark.startMs < cue.endMs;
		if (
			overlap > bestOverlap ||
			(overlap === bestOverlap && overlap > 0 && holdsStart)
		) {
			best = cue;
			bestOverlap = overlap;
		}
	}
	return best?.id ?? null;
}
