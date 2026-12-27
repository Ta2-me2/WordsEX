import * as v from "valibot";
import { asrCueId, splitLong, wordRange } from "../asr";
import { type Cue, tokenize } from "../cues";
import type { LookupAnswer } from "../ports";
import {
	type BatchItem,
	fixBreaks,
	type Idiom,
	type Prep,
} from "../translation";
import { alignPhrases } from "./align";

// Ответ LLM (F4, шаг 3). Форму держит структурный вывод API, но проверяем всё заново:
// ответ мог оборваться, а id и слова идиом схема не проверит.

const IdiomSchema = v.object({
	expr: v.string(),
	meaning: v.string(),
});

const BatchSchema = v.object({
	items: v.array(
		v.object({
			id: v.string(),
			ru: v.string(),
			idioms: v.array(IdiomSchema),
		}),
	),
});

const AsrBatchSchema = v.object({
	phrases: v.array(
		v.object({
			text: v.string(),
			ru: v.string(),
			idioms: v.array(IdiomSchema),
		}),
	),
});

const PrepSchema = v.object({
	glossary: v.array(
		v.object({
			en: v.string(),
			ru: v.string(),
			note: v.optional(v.string()),
		}),
	),
	characters: v.array(
		v.object({
			name: v.string(),
			gender: v.picklist(["m", "f", "unknown"]),
		}),
	),
	synopsis: v.string(),
});

/** Не годен: `refusal` — модель отказалась отвечать (F4: запасной перевод помечается «отказ»). */
export type Parsed<T> =
	| { ok: true; value: T }
	| { ok: false; reason: string; refusal?: true };

function json(text: string): Parsed<unknown> {
	try {
		return { ok: true, value: JSON.parse(text) };
	} catch {
		return { ok: false, reason: "не JSON" };
	}
}

/**
 * Ответ на пачку годен, только если в нём ровно её фразы, каждая с непустым переводом.
 * Идиома с номером слова вне фразы отбрасывается, перевод фразы остаётся.
 */
export function parseBatch(
	text: string,
	batch: readonly Cue[],
): Parsed<BatchItem[]> {
	const raw = json(text);
	if (!raw.ok) return raw;
	const parsed = v.safeParse(BatchSchema, raw.value);
	if (!parsed.success) return { ok: false, reason: "не по схеме" };
	const byId = new Map(batch.map((cue) => [cue.id, cue]));
	const seen = new Set<string>();
	const items: BatchItem[] = [];
	for (const raw of parsed.output.items) {
		// Живой прогон 7b: модель иногда отдаёт id вместе с «#» из разметки промпта.
		const item = { ...raw, id: raw.id.trim().replace(/^#/, "") };
		const cue = byId.get(item.id);
		if (!cue) return { ok: false, reason: `чужой id ${item.id}` };
		if (seen.has(item.id)) return { ok: false, reason: `дубль id ${item.id}` };
		if (!item.ru.trim())
			return { ok: false, reason: `пустой перевод ${item.id}` };
		seen.add(item.id);
		items.push({
			id: item.id,
			ru: fixBreaks(item.ru).trim(),
			idioms: validIdioms(item.idioms, cue.text),
		});
	}
	const lost = batch.find((cue) => !seen.has(cue.id));
	if (lost) return { ok: false, reason: `нет перевода ${lost.id}` };
	return { ok: true, value: items };
}

/**
 * Ответ на пачку автосубтитров (этап 11b): фразы модели выравниваются по словам пачки и получают
 * id-диапазоны; `en` — текст фразы, длинная фраза режется на части. Годен, только если фразы покрыли пачку (`alignPhrases`)
 * и у каждой есть перевод. Идиомы ищутся в тексте фразы.
 */
export function parseAsrBatch(
	text: string,
	batch: readonly Cue[],
): Parsed<BatchItem[]> {
	const raw = json(text);
	if (!raw.ok) return raw;
	const parsed = v.safeParse(AsrBatchSchema, raw.value);
	if (!parsed.success) return { ok: false, reason: "не по схеме" };
	const phrases = parsed.output.phrases;
	const empty = phrases.findIndex((p) => !p.ru.trim());
	if (empty >= 0) return { ok: false, reason: `пустой перевод фразы ${empty}` };
	const aligned = alignPhrases(
		batch,
		phrases.map((p) => p.text),
	);
	if (!aligned.ok) return aligned;
	return {
		ok: true,
		value: aligned.phrases.flatMap(({ id, text: whole, index }) => {
			const phrase = phrases[index];
			const [from = 0, to = 0] = wordRange(id) ?? [];
			// Идиому рез не рвёт: иначе она пропала бы в обеих частях.
			const glued = (phrase?.idioms ?? []).flatMap(({ expr }) => {
				const tokens = locateExpr(whole, expr);
				return tokens ? [tokens] : [];
			});
			// Перевод у частей пока один: его разделит отдельный запрос (`divideRuns`).
			return splitLong({ from, to, text: whole }, glued).map((part) => ({
				id: asrCueId(part.from, part.to),
				en: part.text,
				ru: phrase?.ru.trim() ?? "",
				idioms: validIdioms(phrase?.idioms ?? [], part.text),
			}));
		}),
	};
}

// Слово для сравнения: регистр и вид апострофа не важны.
const key = (word: string) => word.toLowerCase().replace(/’/g, "'");

// Между первым и последним словом идиомы — не больше стольких чужих слов: «gave it all up».
const MAX_GAP = 4;

/**
 * Номера слов `tokenize`, из которых состоит выражение: слова `expr` по порядку, с пропусками
 * не длиннее `MAX_GAP`, самое плотное вхождение. Не нашлось — `null`.
 */
export function locateExpr(text: string, expr: string): number[] | null {
	const words = tokenize(text).map((t) => key(t.text));
	const want = tokenize(expr).map((t) => key(t.text));
	if (!want.length) return null;
	let best: number[] | null = null;
	words.forEach((word, start) => {
		if (word !== want[0]) return;
		const found = [start];
		for (let i = start + 1; i < words.length && found.length < want.length; i++)
			if (words[i] === want[found.length]) found.push(i);
		if (found.length < want.length) return;
		const span = (found.at(-1) ?? start) - start + 1;
		if (span - want.length > MAX_GAP) return;
		if (!best || span < (best.at(-1) ?? 0) - (best[0] ?? 0) + 1) best = found;
	});
	return best;
}

// Идиома, которую не нашли в реплике, отбрасывается: попап её не покажет.
function validIdioms(
	idioms: { expr: string; meaning: string }[],
	text: string,
): Idiom[] {
	return idioms.flatMap(({ expr, meaning }) => {
		const tokens = locateExpr(text, expr);
		return tokens
			? [{ tokens, expr: expr.trim(), meaning: meaning.trim() }]
			: [];
	});
}

export function parsePrep(text: string): Parsed<Prep> {
	const raw = json(text);
	if (!raw.ok) return raw;
	const parsed = v.safeParse(PrepSchema, raw.value);
	if (!parsed.success) return { ok: false, reason: "не по схеме" };
	const { glossary, characters, synopsis } = parsed.output;
	return {
		ok: true,
		value: {
			// `note` только если есть: IndexedDB и сравнение в тестах не любят `undefined`.
			glossary: glossary.map(({ en, ru, note }) =>
				note ? { en, ru, note } : { en, ru },
			),
			characters,
			synopsis,
		},
	};
}

const DivideSchema = v.object({
	sentences: v.array(v.object({ parts: v.array(v.string()) })),
});

/**
 * Переводы по частям, предложение за предложением: `counts` — сколько в каждом частей. Не то число
 * частей или пустая — у этого предложения `null`, остальные годны.
 */
export function parseDivide(
	text: string,
	counts: readonly number[],
): Parsed<(string[] | null)[]> {
	const raw = json(text);
	if (!raw.ok) return raw;
	const parsed = v.safeParse(DivideSchema, raw.value);
	if (!parsed.success) return { ok: false, reason: "не по схеме" };
	const { sentences } = parsed.output;
	if (sentences.length !== counts.length)
		return { ok: false, reason: "не те предложения" };
	return {
		ok: true,
		value: sentences.map((sentence, i) => {
			const parts = sentence.parts.map((part) => part.trim());
			return parts.length === counts[i] && parts.every(Boolean) ? parts : null;
		}),
	};
}

const LookupSchema = v.object({ lemma: v.string(), meaning: v.string() });

/** Начальная форма и её значение в сцене: годны непустые. */
export function parseLookup(text: string): Parsed<LookupAnswer> {
	const raw = json(text);
	if (!raw.ok) return raw;
	const parsed = v.safeParse(LookupSchema, raw.value);
	if (!parsed.success) return { ok: false, reason: "не по схеме" };
	const lemma = parsed.output.lemma.trim();
	const meaning = parsed.output.meaning.trim();
	if (!lemma || !meaning) return { ok: false, reason: "пустое значение" };
	return { ok: true, value: { lemma, meaning } };
}
