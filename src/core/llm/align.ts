import { asrCueId, wordRange } from "../asr";
import { type Cue, joinWords, splitWords, tokenize } from "../cues";

// Нарезка автосубтитров от LLM (F1, DECISIONS п. 103): модель отдаёт фразы текстом, номера слов
// мы находим сами — выравниваем слова фраз по словам пачки. Номера слов модель путает (прогон 7b).

/** Сколько слов пачки должно найтись во фразах модели, иначе ответ не годен. */
export const MIN_MATCHED = 0.9;

/** Слово для сравнения: регистр и вид апострофа не важны. */
export const wordKey = (word: string) => word.toLowerCase().replace(/’/g, "'");

/** Фраза пачки после выравнивания: диапазон слов и текст для показа. */
export interface AlignedPhrase {
	id: string;
	/** Текст модели, если её слова совпали со словами потока; иначе слова потока как есть. */
	text: string;
	/** Номер фразы модели. */
	index: number;
}

export type Aligned =
	| { ok: true; phrases: AlignedPhrase[] }
	| { ok: false; reason: string };

/**
 * Фразы модели → диапазоны слов пачки. Слова сопоставляются наибольшей общей подпоследовательностью;
 * слово пачки без пары уходит к фразе слева (в начале — к первой). Фразы покрывают пачку целиком,
 * без дыр. Найдено меньше `MIN_MATCHED` слов пачки или фраза ни на что не легла — не годен.
 */
export function alignPhrases(
	batch: readonly Cue[],
	phrases: readonly string[],
): Aligned {
	// Слова пачки: номер в потоке и текст. Одно слово — один токен (DECISIONS п. 100).
	const stream: { index: number; text: string; key: string }[] = [];
	for (const cue of batch) {
		const range = wordRange(cue.id);
		const words = splitWords(cue.text);
		if (!range || words.length !== range[1] - range[0] + 1)
			return { ok: false, reason: `фраза ${cue.id} не по словам` };
		// Сравниваем токен, а не слово: `GPT-1.` и `GPT-1` — одно слово.
		words.forEach((text, k) => {
			stream.push({
				index: range[0] + k,
				text,
				key: wordKey(tokenize(text)[0]?.text ?? text),
			});
		});
	}
	const said: { phrase: number; key: string }[] = [];
	phrases.forEach((text, phrase) => {
		for (const token of tokenize(text))
			said.push({ phrase, key: wordKey(token.text) });
	});

	const pairs = lcs(
		stream.map((w) => w.key),
		said.map((w) => w.key),
	);
	if (pairs.length < stream.length * MIN_MATCHED)
		return {
			ok: false,
			reason: `слова не совпали: ${pairs.length} из ${stream.length}`,
		};

	// Фраза каждого слова пачки: у слова с парой — фраза пары, без пары — как у слова слева.
	const owner: (number | null)[] = stream.map(() => null);
	for (const [s, m] of pairs) owner[s] = said[m]?.phrase ?? null;
	const firstOwned = owner.find((p) => p !== null) ?? 0;
	let current = firstOwned;
	for (let s = 0; s < owner.length; s++) {
		const own = owner[s];
		if (own === null || own === undefined) owner[s] = current;
		else current = own;
	}

	const result: AlignedPhrase[] = [];
	for (let s = 0; s < stream.length; ) {
		const phrase = owner[s] ?? 0;
		let e = s;
		while (e + 1 < stream.length && owner[e + 1] === phrase) e++;
		const words = stream.slice(s, e + 1);
		const model = phrases[phrase] ?? "";
		const same =
			tokenize(model)
				.map((t) => wordKey(t.text))
				.join(" ") === words.map((w) => w.key).join(" ");
		result.push({
			id: asrCueId(words[0]?.index ?? 0, words.at(-1)?.index ?? 0),
			text: same ? model.trim() : joinWords(words.map((w) => w.text)),
			index: phrase,
		});
		s = e + 1;
	}
	const placed = new Set(result.map((p) => p.index));
	const lost = phrases.findIndex((_, i) => !placed.has(i));
	if (lost >= 0)
		return { ok: false, reason: `фраза ${lost} ни на что не легла` };
	if (placed.size !== result.length)
		return { ok: false, reason: "фразы перепутаны" };
	return { ok: true, phrases: result };
}

/** Наибольшая общая подпоследовательность: пары индексов (a, b) по порядку. На пачку ~300 слов. */
export function lcs(
	a: readonly string[],
	b: readonly string[],
): [number, number][] {
	const n = a.length;
	const m = b.length;
	const table = new Uint16Array((n + 1) * (m + 1));
	const at = (i: number, j: number) => table[i * (m + 1) + j] ?? 0;
	for (let i = n - 1; i >= 0; i--)
		for (let j = m - 1; j >= 0; j--)
			table[i * (m + 1) + j] =
				a[i] === b[j]
					? at(i + 1, j + 1) + 1
					: Math.max(at(i + 1, j), at(i, j + 1));
	const pairs: [number, number][] = [];
	for (let i = 0, j = 0; i < n && j < m; ) {
		if (a[i] === b[j]) {
			pairs.push([i, j]);
			i++;
			j++;
		} else if (at(i + 1, j) >= at(i, j + 1)) i++;
		else j++;
	}
	return pairs;
}
