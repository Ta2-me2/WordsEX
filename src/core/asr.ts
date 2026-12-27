import { type Cue, hasUnspaced, joinWords, textWidth, tokenize } from "./cues";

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
/**
 * Первый проход эвристики: длинное предложение и монолог без пауз делятся (DECISIONS п. 101). Число
 * не менять: переводы ИИ в кэше держатся за границы этих фраз (`llmRuns`).
 */
export const MAX_WORDS = 18;
/** Потолок фразы автосубтитров — две строки по 42 знака (этап 36, DECISIONS п. 309). */
export const MAX_PHRASE_WIDTH = 84;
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
	// Второй проход: что не влезло в две строки, делим ещё раз. Границы первого остаются.
	const refine = (from: number, to: number) => {
		let start = from;
		const part = words.slice(from, to + 1);
		for (const last of cutsOf(
			part.map((w) => w.text),
			(i) => gapAfter(words, from + i) - WORD_MS,
		)) {
			emit(start, from + last);
			start = from + last + 1;
		}
	};
	const split = (from: number, to: number) => {
		if (to - from + 1 <= MAX_WORDS) return refine(from, to);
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

// Цена места реза: меньше — естественнее.
const COMMA_COST = 0;
const JOIN_COST = 3;
const WORD_COST = 12;
const STICKY_COST = 26;
const GLUED_COST = 200;
// Каждая часть стоит столько: лишний раз не режем. Обрывок вроде «So,» — дороже плохого места.
const PART_COST = 3;
const STUB_COST = 14;
const STUB_WIDTH = 20;
// Насколько дороже неровные части.
const UNEVEN_COST = 8;

const setOf = (words: string) => new Set(words.split(" "));
// Английские слова: с этих начинается новая мысль…
const JOINS = setOf(
	"and but or so because if that which who when where while as than though although since until unless what how why",
);
// …этими часть не кончается никогда…
const HANGING = setOf(
	"a an the my your his its our their of to from with for at by into about between without and but or because if than as when where while which although though until unless very every each",
);
// …эти держатся за следующее слово, если оно не начинает новую мысль («after that | and we»)…
const LEANING = setOf(
	"there that this these those they were been being have will would could should must might does some any many more most only just even also such other another over under before after through not",
);
// …а эти — за предыдущее: «ends up», «kind of».
const TRAILING = setOf("up out off down away back of");
const lettersOf = (word: string) =>
	word.toLowerCase().replace(/[^\p{L}\p{N}\p{M}'’-]/gu, "");

/**
 * Насколько плохо резать между словами. Языка нарезка не знает, поэтому кроме английских слов
 * смотрит на длину: короткое слово почти везде служебное и держится за следующее, а число — за
 * то, что считает.
 */
function cutCost(left: string, right: string, pauseMs: number): number {
	if (CLAUSE_END.test(left) || SENTENCE_END.test(left)) return COMMA_COST;
	const before = lettersOf(left);
	const next = lettersOf(right);
	// Пауза — тоже повод: полсекунды снимают полцены.
	const pause = Math.min(6, Math.max(0, pauseMs) / 100);
	const short = (word: string) => word.length <= 3;
	// Письмо без пробелов: частица или хвост слова (は, から, 的) часть не начинает.
	const holds = hasUnspaced(right)
		? /^(?:.|\p{Script=Hiragana}{2})$/u.test(next)
		: HANGING.has(before) || TRAILING.has(next);
	if (holds) return STICKY_COST - pause;
	if (hasUnspaced(right)) return WORD_COST - pause;
	if (JOINS.has(next)) return JOIN_COST;
	if (short(before) || LEANING.has(before) || /^\p{N}/u.test(before))
		return STICKY_COST - pause;
	return WORD_COST - (short(next) ? 5 : 0) - pause;
}

/**
 * Номера последних слов частей: каждая не шире `MAX_PHRASE_WIDTH`, места реза — самые дешёвые в
 * сумме. Влезает целиком — одна часть. `glued` — между словами `i` и `i + 1` не резать (идиома).
 */
function cutsOf(
	words: readonly string[],
	pauseAfter: (i: number) => number = () => 0,
	glued: (i: number) => boolean = () => false,
): number[] {
	const widthOf = (from: number, to: number) =>
		textWidth(joinWords(words.slice(from, to)));
	const total = widthOf(0, words.length);
	if (total <= MAX_PHRASE_WIDTH) return [words.length - 1];
	const even = total / Math.ceil(total / MAX_PHRASE_WIDTH);
	// best[k] — цена лучшей нарезки первых `k` слов, from[k] — где начинается её последняя часть.
	const best = [0];
	const from = [0];
	for (let end = 1; end <= words.length; end++) {
		best[end] = Number.POSITIVE_INFINITY;
		for (let start = end - 1; start >= 0; start--) {
			const width = widthOf(start, end);
			// Одно слово шире потолка (адрес сайта) остаётся само по себе.
			if (width > MAX_PHRASE_WIDTH && start < end - 1) break;
			const place =
				end === words.length
					? 0
					: glued(end - 1)
						? GLUED_COST
						: cutCost(
								words[end - 1] ?? "",
								words[end] ?? "",
								pauseAfter(end - 1),
							);
			const cost =
				(best[start] ?? 0) +
				place +
				PART_COST +
				(width < STUB_WIDTH ? STUB_COST : 0) +
				UNEVEN_COST * ((width - even) / MAX_PHRASE_WIDTH) ** 2;
			if (cost < (best[end] ?? 0)) {
				best[end] = cost;
				from[end] = start;
			}
		}
	}
	const cuts: number[] = [];
	for (let end = words.length; end > 0; end = from[end] ?? 0)
		cuts.unshift(end - 1);
	return cuts;
}

// Открывающая кавычка или скобка — начало следующей части, а не хвост предыдущей.
const OPENING = /["“„«‹(「『（¿¡]/;

/**
 * Фраза модели шире двух строк → части (`cutsOf`). Слово фразы — один токен (DECISIONS п. 100),
 * поэтому номера слов считаем по токенам; `glued` — слова идиом, от первого до последнего.
 */
export function splitLong(
	phrase: LlmPhrase,
	glued: readonly (readonly number[])[] = [],
): LlmPhrase[] {
	const { from, to, text } = phrase;
	const tokens = tokenize(text);
	if (textWidth(text) <= MAX_PHRASE_WIDTH || tokens.length !== to - from + 1)
		return [phrase];
	const starts = tokens.map(({ start }, i) => {
		if (!i) return 0;
		let at = start;
		while (OPENING.test(text[at - 1] ?? "")) at--;
		return at;
	});
	const chunk = (first: number, last: number) =>
		text.slice(starts[first], starts[last + 1]).trimEnd();
	const cuts = cutsOf(
		tokens.map((_, i) => chunk(i, i)),
		undefined,
		(i) => glued.some((g) => (g[0] ?? 0) <= i && i < (g.at(-1) ?? 0)),
	);
	return cuts.map((last, k) => {
		const first = k ? (cuts[k - 1] ?? 0) + 1 : 0;
		return { from: from + first, to: from + last, text: chunk(first, last) };
	});
}

/** Части разрезанной фразы в ответе пачки: идут подряд, перевод один, вместе шире потолка. */
export function splitRuns<T extends { id: string; ru: string; en?: string }>(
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
			textWidth(run.map((item) => item.en ?? "").join(" ")) > MAX_PHRASE_WIDTH,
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
