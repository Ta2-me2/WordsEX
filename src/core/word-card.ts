import { type DictEntry, dictKey } from "./dictionary";
import { ARTICLE, functionWord } from "./function-words";
import type { LangCode, LangPair } from "./languages";
import type { TranslatorPack } from "./ports";

// Карточка слова для попапа (F5, слой 1): 1–3 русских слова — читается за полсекунды
// (живая проверка 14a: транскрипция, части речи и списки значений — перебор).

export type WordCard =
	| { kind: "words"; word: string; words: string[] }
	// Переводить нечего (артикль): пометка вместо перевода.
	| { kind: "note"; word: string; note: string }
	// Статьи нет — слово даст Translator (SPEC §5 «Словарь»).
	| { kind: "unknown"; word: string };

export const MAX_WORDS = 3;
// Переводы длиннее — обороты из таблицы переводов («поставить в тупик»): в попап — только если больше нечего.
const MAX_PARTS = 2;
const STEM = 5;
// Видовые пары глаголов расходятся раньше: «принимать / принять».
const VERB_STEM = 4;
const SHORT = 4;

const isVerb = (word: string) => /ть(ся)?$/.test(word);

/**
 * Однокоренные и видовые пары — одно слово: «допускать / допустить», «принимать / принять».
 * Короткие слова («я», «ли», «бег») — только при полном совпадении.
 */
function sameRoot(a: string, b: string): boolean {
	if (Math.min(a.length, b.length) < SHORT) return a === b;
	let common = 0;
	while (common < a.length && a[common] === b[common]) common++;
	return common >= (isVerb(a) && isVerb(b) ? VERB_STEM : STEM);
}

// С большой буквы — имя из таблицы переводов («Уиллом» у would), а не перевод слова.
const isName = (ru: string) => ru[0] !== ru[0]?.toLowerCase();

/**
 * Переводы по порядку: сначала первый перевод каждого значения, потом вторые. Значения статей
 * чередуются: у `left` — и «левый», и «оставлять» от leave.
 */
function inOrder(entries: readonly DictEntry[]): string[] {
	const out: string[] = [];
	const senses = Math.max(0, ...entries.map((e) => e.senses.length));
	const variants = Math.max(
		0,
		...entries.flatMap((e) => e.senses.map((s) => s.ru.length)),
	);
	for (let v = 0; v < variants; v++)
		for (let s = 0; s < senses; s++)
			for (const entry of entries) {
				const ru = entry.senses[s]?.ru[v]?.trim();
				if (ru) out.push(ru);
			}
	return out;
}

// Английские значения (27h): подписи таблиц переводов Викисловаря — короткие определения
// («to move quickly on two feet»). Пометки и отсылки срезаем, длинные — в конец очереди.
const MAX_GLOSS_WORDS = 8;

export function cleanGloss(gloss: string): string {
	return gloss
		.replace(/^\([^)]*\)\s*/, "")
		.replace(/\s+—\s+see also.*$/i, "")
		.replace(/;\s*hence$/i, "")
		.replace(/\s+/g, " ")
		.trim();
}

function englishCard(word: string, entries: readonly DictEntry[]): WordCard {
	if (functionWord(dictKey(word))?.[0] === ARTICLE)
		return { kind: "note", word, note: "article" };
	const all: string[] = [];
	const senses = Math.max(0, ...entries.map((e) => e.senses.length));
	for (let i = 0; i < senses; i++)
		for (const entry of entries) {
			const gloss = cleanGloss(entry.senses[i]?.gloss ?? "");
			if (gloss && !all.includes(gloss)) all.push(gloss);
		}
	const short = all.filter((g) => g.split(" ").length <= MAX_GLOSS_WORDS);
	const words = (short.length ? short : all).slice(0, MAX_WORDS);
	return words.length
		? { kind: "words", word, words }
		: { kind: "unknown", word };
}

/**
 * Значения не на русском и не на английском (Я4a-2): у словаря их нет, русские слова тут — чужие.
 * Артикль — пометкой, остальное — `unknown`: строку даст переводчик (п. 269).
 */
function otherCard(word: string): WordCard {
	return functionWord(dictKey(word))?.[0] === ARTICLE
		? { kind: "note", word, note: "article" }
		: { kind: "unknown", word };
}

/**
 * Слово как в реплике и его статьи (`lookup`) → 1–3 перевода. Служебные слова — свои переводы,
 * а не словарные (`function-words.ts`). Нет переводов — `unknown`. Значения по-английски (27h) —
 * короткие определения из той же статьи.
 */
export function wordCard(
	word: string,
	entries: readonly DictEntry[],
	lang: LangCode = "ru",
): WordCard {
	if (lang === "en") return englishCard(word, entries);
	if (lang !== "ru") return otherCard(word);
	const own = functionWord(dictKey(word));
	if (own?.[0] === ARTICLE) return { kind: "note", word, note: ARTICLE };
	if (own) return { kind: "words", word, words: [...own] };
	const all = inOrder(entries);
	const short = all.filter(
		(ru) => ru.split(" ").length <= MAX_PARTS && !isName(ru),
	);
	const words: string[] = [];
	for (const ru of short.length ? short : all) {
		const key = ru.toLowerCase();
		if (words.some((w) => sameRoot(w.toLowerCase(), key))) continue;
		words.push(ru);
		if (words.length === MAX_WORDS) break;
	}
	return words.length
		? { kind: "words", word, words }
		: { kind: "unknown", word };
}

/**
 * Перевод слова без статьи — от переводчика без ключа, по паре «язык дорожки → язык значений» (Я3).
 * Только со скачанным пакетом: наведение — не жест, скачивание с него не начнётся. Нет пакета — `null`.
 */
export function translateWord(pack: TranslatorPack) {
	return async (word: string, pair: LangPair): Promise<string | null> => {
		if ((await pack.availability(pair)) !== "available") return null;
		const translator = await pack.open(pair);
		const { items } = await translator.translateBatch([
			{ id: "word", startMs: 0, endMs: 0, text: word },
		]);
		return items[0]?.ru ?? null;
	};
}
