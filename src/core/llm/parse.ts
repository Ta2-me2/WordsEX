import * as v from "valibot";
import { type Cue, tokenize } from "../cues";
import type { BatchItem, Idiom, Prep } from "../translation";

// Ответ LLM (F4, шаг 3). Форму держит структурный вывод API, но проверяем всё заново:
// ответ мог оборваться, а id и номера слов схема не проверит.

const IdiomSchema = v.object({
	tokens: v.array(v.pipe(v.number(), v.integer())),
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

export type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string };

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
	for (const item of parsed.output.items) {
		const cue = byId.get(item.id);
		if (!cue) return { ok: false, reason: `чужой id ${item.id}` };
		if (seen.has(item.id)) return { ok: false, reason: `дубль id ${item.id}` };
		if (!item.ru.trim())
			return { ok: false, reason: `пустой перевод ${item.id}` };
		seen.add(item.id);
		items.push({
			id: item.id,
			ru: item.ru.trim(),
			idioms: validIdioms(item.idioms, tokenize(cue.text).length),
		});
	}
	const lost = batch.find((cue) => !seen.has(cue.id));
	if (lost) return { ok: false, reason: `нет перевода ${lost.id}` };
	return { ok: true, value: items };
}

function validIdioms(idioms: Idiom[], count: number): Idiom[] {
	return idioms.flatMap((idiom) => {
		const tokens = [...new Set(idiom.tokens)].sort((a, b) => a - b);
		const inside =
			tokens.length > 0 && tokens.every((i) => i >= 0 && i < count);
		if (!inside || !idiom.expr.trim()) return [];
		return [{ tokens, expr: idiom.expr.trim(), meaning: idiom.meaning.trim() }];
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
