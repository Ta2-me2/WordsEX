import { signal } from "@preact/signals";
import type { Cue, Token } from "./cues";
import {
	contraction,
	type DictEntry,
	dictKey,
	mainEntry,
	spelling,
} from "./dictionary";
import { meaningsLang, t } from "./i18n";
import type { LangCode } from "./languages";
import type { LookupAnswer, WordLookup } from "./ports";
import { type WordCard, wordCard } from "./word-card";

// Коллекция слов (F6): «+» и ✓ в попапе, подсветка сохранённого.

/** Строка `words` (SPEC §5). `lemmas` — только для подсветки и дублей, в Words не уходит. */
export interface WordRow {
	id: string;
	videoKey: string;
	cueId: string;
	startMs: number;
	endMs: number;
	/** Начальная форма: run, give up. Форма из субтитров остаётся в `example`. */
	term: string;
	lemmas: string[];
	meaning: string;
	generalMeanings: string[];
	ipa?: string;
	example: string;
	exampleTranslation?: string;
	audioKey?: string;
	createdAt: number;
	exportedAt?: number;
	/** Написание и колода, с которыми слово ушло в Words (М4): по ним уходит отмена. */
	sentTerm?: string;
	sentDeck?: string;
	/** Клип, чей голос уже ушёл в Words пакетом сбора (М4b): повторно его не шлём. */
	clipSentKey?: string;
	/**
	 * Язык значения (27h): `en` — значение по-английски, слово идёт в профиль Words en→en, туда
	 * же — отмена. Нет — русский.
	 */
	lang?: LangCode;
	/** Изучаемый язык слова — язык дорожки (Я1, схема v12): профиль Words `learning → lang`. */
	learning: LangCode;
}

/** Сохранённое слово на вкладке: подсветка и ✓ в попапе. */
export interface SavedWord {
	id: string;
	lemmas: string[];
	/** Изучаемый язык слова (Я8a); нет — английский. */
	learning?: LangCode;
}

/**
 * Сохранённые слова языка дорожки (Я8a): немецкое «die» не горит на английской дорожке, а ✓ в
 * попапе не отменяет слово другого языка.
 */
export const savedOfLang = <T extends Pick<SavedWord, "learning">>(
	saved: readonly T[],
	lang: LangCode,
): T[] => saved.filter((word) => (word.learning ?? "en") === lang);

/** Что попап передаёт в `add`; `term` — как в реплике, остальное коллекция берёт из словаря. */
export interface NewWord {
	videoKey: string;
	cue: Cue;
	term: string;
	meaning: string;
	exampleTranslation?: string;
	/** Язык дорожки, с которой слово (Я1). */
	learning: LangCode;
}

/** Хранилище слов; БД живёт в фоне. */
export interface WordStore {
	savedWords(): Promise<SavedWord[]>;
	addWord(row: WordRow): Promise<void>;
	deleteWord(id: string): Promise<void>;
	refineWord(id: string, from: string, patch: WordRefine): Promise<void>;
	/** Значение уточнено или уточнять нечего: слово можно отправлять в Words (М4). */
	wordReady(id: string): Promise<void>;
}

/** Что LLM уточняет после сохранения. `lemma` добавляется к `lemmas`, а не заменяет их. */
export interface WordRefine {
	term: string;
	lemma: string;
	meaning: string;
	generalMeanings?: string[];
	ipa?: string;
}

/** Леммы слова или словосочетания. Стяжение — только оно само: иначе `I'm` подсветит все формы be. */
export function termLemmas(
	term: string,
	entries: readonly DictEntry[],
): string[] {
	const key = dictKey(term);
	if (contraction(key)) return [key];
	const lemmas = [...new Set(entries.map((entry) => entry.lemma))];
	return lemmas.length ? lemmas : [key];
}

/**
 * Начальная форма по словарю, до ответа LLM. Стяжение и слово без статьи — как есть. Написание
 * статьи — как в словаре языка (`Zeile`, Я6b), у английского его нет — ключ леммы.
 */
export function baseForm(
	term: string,
	entries: readonly DictEntry[],
	lang: LangCode = "en",
): string {
	if (contraction(dictKey(term))) return term;
	const entry = mainEntry(entries);
	return entry ? spelling(entry, lang, term) : term;
}

/** Транскрипция для Words: чтение у японского и китайского (кана, пиньинь, Я9b), иначе IPA. */
export const transcriptionOf = (entry: DictEntry | undefined) =>
	entry?.read ?? entry?.ipa;

// Сколько чужих слов может стоять между словами выражения: «pull it off», «gave it all up».
const MAX_GAP = 2;

function matchAt(
	sets: readonly Set<string>[],
	start: number,
	parts: readonly string[],
): number[] | null {
	if (!sets[start]?.has(parts[0] ?? "")) return null;
	const hit = [start];
	for (const part of parts.slice(1)) {
		const prev = hit.at(-1) ?? start;
		const next = sets
			.slice(prev + 1, prev + 2 + MAX_GAP)
			.findIndex((set) => set.has(part));
		if (next < 0) return null;
		hit.push(prev + 1 + next);
	}
	return hit;
}

/** Ключи каждого токена: он сам и его леммы по словарю. */
export function tokenSets(
	tokens: readonly Token[],
	found: Record<string, DictEntry[]>,
): Set<string>[] {
	return tokens.map(
		(token) =>
			new Set([
				dictKey(token.text),
				...termLemmas(token.text, found[token.text] ?? []),
			]),
	);
}

/** Первая реплика (по `tokenSets` каждой), где горит хоть одна из лемм; нет — -1. */
export function firstMatch(
	cues: readonly (readonly Set<string>[])[],
	lemmas: readonly string[],
): number {
	for (let c = 0; c < cues.length; c++) {
		const sets = cues[c] ?? [];
		for (const lemma of lemmas) {
			const parts = lemma.split(" ");
			for (let i = 0; i < sets.length; i++)
				if (matchAt(sets, i, parts)) return c;
		}
	}
	return -1;
}

/**
 * Номера токенов реплики, которые надо выделить (F2). Выражение — от первого слова до последнего,
 * вместе с разрывающими: «pull it off». У токена считается и он сам: выражение без статьи лежит
 * как в реплике («pulled it off»), а леммы его слов — уже другие.
 */
export function savedTokens(
	tokens: readonly Token[],
	found: Record<string, DictEntry[]>,
	saved: readonly Pick<SavedWord, "lemmas">[],
): Set<number> {
	const sets = tokenSets(tokens, found);
	const out = new Set<number>();
	for (const word of saved)
		for (const lemma of word.lemmas) {
			const parts = lemma.split(" ");
			for (let i = 0; i < tokens.length; i++) {
				const hit = matchAt(sets, i, parts);
				for (let n = i; hit && n <= (hit.at(-1) ?? i); n++) out.add(n);
			}
		}
	return out;
}

/** Записи этого слова в коллекции (F6), во всех сериях: есть — в попапе ✓. */
export const savedFor = (
	lemmas: readonly string[],
	saved: readonly SavedWord[],
): string[] =>
	saved
		.filter((word) => word.lemmas.some((lemma) => lemmas.includes(lemma)))
		.map((word) => word.id);

/** Слово есть среди известных из Words: «+» не нужен, оно уже там. */
export const knownFor = (
	lemmas: readonly string[],
	known: readonly Pick<SavedWord, "lemmas">[],
): boolean =>
	known.some((word) => word.lemmas.some((lemma) => lemmas.includes(lemma)));

/** Значение при сохранении: выражение — значение от LLM, слово — переводы попапа. */
export function firstMeaning(
	card: WordCard | { kind: "loading"; word: string },
	fallback: string | null | undefined,
	idiomMeaning?: string,
): string {
	if (idiomMeaning) return idiomMeaning;
	if (card.kind === "words") return card.words.join(", ");
	if (card.kind === "unknown") return fallback || card.gloss?.join(", ") || "";
	return "";
}

/** Статус слова (F6). */
export const wordStatus = (row: Pick<WordRow, "exportedAt" | "sentDeck">) =>
	row.sentDeck
		? t("in Words", "в Words")
		: row.exportedAt
			? t("exported", "экспортировано")
			: t("saved", "сохранено");

const pad = (n: number) => String(n).padStart(2, "0");

/** Тайм-код реплики: 12:34, с часами — 1:02:03. */
export function timeCode(ms: number): string {
	const total = Math.floor(ms / 1000);
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Слова вкладки. `saved` — все сохранённые, новые сверху. */
export function createCollection(deps: {
	store: WordStore;
	lookup: WordLookup;
	now?: () => number;
}) {
	const saved = signal<readonly SavedWord[]>([]);
	const refresh = () =>
		deps.store.savedWords().then(
			(list) => {
				saved.value = list;
			},
			(error: unknown) =>
				console.warn("[Words EX] слова не прочитались", error),
		);
	void refresh();
	/** Статьи слова по словарю языка дорожки; у английского — прежний словарь. */
	const entriesOf = async (term: string, learning: LangCode) =>
		(
			await (learning === "en"
				? deps.lookup.lookupWords([term])
				: deps.lookup.lookupWords([term], learning))
		)[term] ?? [];
	return {
		saved,
		refresh,
		/** Сохраняет слово и возвращает `id`. Ошибка записи — исключение. */
		async add(word: NewWord): Promise<string> {
			const { term, cue } = word;
			// Словарь и служебные слова — языка дорожки (Я6b): немецкое «Was» — не английское «be»
			// (Я4b). Словарь языка ещё не загружен — статей нет, слово ложится как в реплике.
			const entries = await entriesOf(term, word.learning);
			const card = wordCard(term, entries, meaningsLang.peek(), word.learning);
			const ipa = transcriptionOf(mainEntry(entries));
			const id = crypto.randomUUID();
			await deps.store.addWord({
				id,
				videoKey: word.videoKey,
				cueId: cue.id,
				startMs: cue.startMs,
				endMs: cue.endMs,
				term: baseForm(term, entries, word.learning),
				lemmas: termLemmas(term, entries),
				meaning: word.meaning,
				generalMeanings: card.kind === "words" ? card.words : [],
				...(ipa && { ipa }),
				example: cue.text,
				...(word.exampleTranslation && {
					exampleTranslation: word.exampleTranslation,
				}),
				createdAt: (deps.now ?? Date.now)(),
				...(meaningsLang.peek() !== "ru" && { lang: meaningsLang.peek() }),
				learning: word.learning,
			});
			await refresh();
			return id;
		},
		/** Слово готово к отправке в Words: фон отправит его сейчас, а не по страховке через минуту. */
		ready: (id: string) => deps.store.wordReady(id),
		/** ✓ в попапе: слово убрано совсем, снова «+». */
		async remove(ids: readonly string[]) {
			await Promise.all(ids.map((id) => deps.store.deleteWord(id)));
			await refresh();
		},
		/**
		 * Ответ LLM после сохранения: начальная форма и её значение в этой реплике. Правку значения
		 * в панели не затирает. Стяжение остаётся собой (`termLemmas`). Статья — той формы, что
		 * назвала LLM: у `saw` в смысле «видел» IPA и значения от `see`. `learning` — язык дорожки:
		 * у слова не с английской словарь не спрашиваем, как и в `add` (Я4b).
		 */
		async refine(
			id: string,
			word: { term: string; meaning: string },
			{ lemma, meaning }: LookupAnswer,
			learning: LangCode = "en",
		) {
			const base =
				learning === "en" && contraction(dictKey(word.term))
					? word.term
					: lemma;
			const entries = await entriesOf(base, learning);
			const card = wordCard(base, entries, meaningsLang.peek(), learning);
			const ipa = transcriptionOf(mainEntry(entries));
			await deps.store.refineWord(id, word.meaning, {
				term: base,
				lemma: dictKey(base),
				meaning,
				...(card.kind === "words" && { generalMeanings: card.words }),
				...(ipa && { ipa }),
			});
		},
	};
}

export type Collection = ReturnType<typeof createCollection>;
