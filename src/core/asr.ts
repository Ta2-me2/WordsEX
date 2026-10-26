import type { Cue } from "./cues";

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

const SENTENCE_END = /[.?!…]["'”’)]*$/;
const CLAUSE_END = /[,;:—–]["'”’)]*$/;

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
 * пунктуация: тогда режем по концам предложений, иначе — по паузам ≥ `PAUSE_MS`. Смена
 * говорящего — граница всегда. Длиннее `MAX_WORDS` — делим по запятой или самой длинной паузе.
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
			text: words
				.slice(from, to + 1)
				.map((w) => w.text)
				.join(" "),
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
			(punctuated
				? SENTENCE_END.test(word.text)
				: gapAfter(words, i) - WORD_MS >= PAUSE_MS);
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
