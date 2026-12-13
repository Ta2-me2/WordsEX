import {
	type DictEntry,
	dictKey,
	langKey,
	mainEntry,
	spelling,
} from "./dictionary";
import { ARTICLE, functionWord } from "./function-words";
import type { LangCode, LangPair } from "./languages";
import type { TranslatorPack } from "./ports";

// Карточка слова для попапа (F5, слой 1): 1–3 русских слова — читается за полсекунды
// (живая проверка 14a: транскрипция, части речи и списки значений — перебор).

export type WordCard =
	| { kind: "words"; word: string; words: string[]; lemma?: string }
	// Переводить нечего (артикль): пометка вместо перевода.
	| { kind: "note"; word: string; note: string }
	// Статьи нет — слово даст Translator (SPEC §5 «Словарь»). `lemma` — начальная форма из словаря
	// языка, когда переводов на языке значений у словаря нет (Я6b). `gloss` — английское значение той
	// же статьи (Я10a, Н7): его видно, пока переводчик не дал строку (недоступен или не скачан).
	| { kind: "unknown"; word: string; lemma?: string; gloss?: string[] };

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

function englishCard(
	word: string,
	entries: readonly DictEntry[],
	learning: LangCode = "en",
): WordCard {
	if (functionWord(keyOf(learning, word), learning)?.[0] === ARTICLE)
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
function otherCard(word: string, learning: LangCode = "en"): WordCard {
	return functionWord(keyOf(learning, word), learning)?.[0] === ARTICLE
		? { kind: "note", word, note: "article" }
		: { kind: "unknown", word };
}

/** Ключ слова для служебных слов и словаря: у английского — `dictKey`, у языка — `langKey`. */
const keyOf = (lang: LangCode, word: string) =>
	lang === "en" ? dictKey(word) : langKey(lang, word);

/**
 * Слово как в реплике и его статьи (`lookup`) → 1–3 перевода. Служебные слова — свои переводы,
 * а не словарные (`function-words.ts`). Нет переводов — `unknown`. Значения по-английски (27h) —
 * короткие определения из той же статьи. `learning` — язык дорожки (Я6b): его служебные слова,
 * а у не английского — ещё строка начальной формы с родом (`lemmaLine`).
 */
export function wordCard(
	word: string,
	entries: readonly DictEntry[],
	lang: LangCode = "ru",
	learning: LangCode = "en",
): WordCard {
	const card = baseCard(word, entries, lang, learning);
	if (learning === "en" || card.kind === "note") return card;
	if (functionWord(keyOf(learning, word), learning)) return card;
	const lemma = lemmaLine(word, entries, learning);
	return lemma ? { ...card, lemma } : card;
}

function baseCard(
	word: string,
	entries: readonly DictEntry[],
	lang: LangCode,
	learning: LangCode,
): WordCard {
	if (lang === "en") return englishCard(word, entries, learning);
	if (lang !== "ru") return otherCard(word, learning);
	const own = functionWord(keyOf(learning, word), learning);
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
	if (words.length) return { kind: "words", word, words };
	const english = englishCard(word, entries, learning);
	return english.kind === "words"
		? { kind: "unknown", word, gloss: english.words }
		: { kind: "unknown", word };
}

// Строка начальной формы (Я6b, решение пользователя 07.12.2026): серая, над переводами — только если
// она что-то добавляет: лемма не равна слову (`ist` → sein) или у существительного есть род
// (`Zeile` → die Zeile). Род — артиклем, где он однозначен; у языков без артиклей — пометкой.

type Gender = "m" | "f" | "n" | "c";

/** Определённый артикль по роду. Нет языка или рода — пометка «· f». */
const GENDER_ARTICLES: Partial<
	Record<LangCode, Partial<Record<Gender, string>>>
> = {
	de: { m: "der", f: "die", n: "das" },
	es: { m: "el", f: "la" },
	fr: { m: "le", f: "la" },
	it: { m: "il", f: "la" },
	pt: { m: "o", f: "a" },
	nl: { m: "de", f: "de", c: "de", n: "het" },
	sv: { c: "en", n: "ett" },
	da: { c: "en", n: "et" },
	nb: { m: "en", f: "ei", n: "et" },
	el: { m: "ο", f: "η", n: "το" },
};

const VOWEL = /^[aeiouàâäéèêëîïíìôöóòûüúùh]/i;
// Итальянский мужской — `lo` перед s + согласная, z, gn, ps, x, y.
const IT_LO = /^(s[^aeiouàèéìòù]|z|gn|ps|x|y)/i;

function articleOf(
	lang: LangCode,
	g: Gender,
	word: string,
): string | undefined {
	const article = GENDER_ARTICLES[lang]?.[g];
	if (!article) return undefined;
	// Элизия перед гласной: l'homme, l'acqua.
	if ((lang === "fr" || lang === "it") && VOWEL.test(word)) return "l'";
	if (lang === "it" && g === "m" && IT_LO.test(word)) return "lo";
	return article;
}

/** Род статьи с артиклем языка: `die Zeile`, `der/das Teil`; без артиклей — `книга · f`. */
function withGender(lang: LangCode, head: string, g: string): string {
	const genders = g.split("/") as Gender[];
	const articles = genders.map((one) => articleOf(lang, one, head));
	if (articles.every(Boolean)) {
		const unique = [...new Set(articles)];
		const article = unique.join("/");
		return article === "l'" ? `l'${head}` : `${article} ${head}`;
	}
	return `${head} · ${g}`;
}

/**
 * Начальная форма слова с родом для попапа (Я6b): по первой статье с русскими словами, нет таких —
 * по первой. С чтением у японского и китайского (Я9b). Словосочетание, слово без статьи и лемма,
 * равная слову, без рода и чтения, — `null`.
 */
export function lemmaLine(
	word: string,
	entries: readonly DictEntry[],
	lang: LangCode,
): string | null {
	const entry = mainEntry(entries);
	if (!entry || /\s/.test(word.trim())) return null;
	const head = spelling(entry, lang, word);
	// Род — только у существительного: у `sein` он от «das Sein», а первым идёт глагол.
	if (entry.g && entry.pos[0] === "noun")
		return withGender(lang, head, entry.g);
	// Чтение (Я9b) — всегда: `飲む · のむ`, `学习 · xuéxí`.
	if (entry.read) return `${head} · ${entry.read}`;
	return langKey(lang, head) === langKey(lang, word) ? null : head;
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
