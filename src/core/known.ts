import { type ReadonlySignal, signal } from "@preact/signals";
import { type SavedWord, termLemmas } from "./collection";
import { contraction, type DictEntry, dictKey } from "./dictionary";
import { articlesOf, functionWord } from "./function-words";
import { t } from "./i18n";
import { type LangCode, langName } from "./languages";
import { HEAR_SUFFIX } from "./video";

// Импорт из Words (F10): слова, которые уже учатся в Words, подсвечиваются в субтитрах.

/** Строка `known` (SPEC §5). Выражение — `lemma` с пробелом. */
export interface KnownRow {
	/** Изучаемый язык профиля Words, откуда слово (Я7b): ключ таблицы — `[learning+lemma]`. */
	learning: LangCode;
	lemma: string;
	term: string;
	source: "words";
	importedAt: number;
	/** Выучено в Words (`stage: "known"`, М8): в Words, но не подсвечивается. */
	mature?: true;
}

export interface KnownTerms {
	words: string[];
	expressions: string[];
	/** Термины из `words`/`expressions`, у которых все записи Words выучены (М8). */
	mature?: string[];
}

/** Лемма известного слова для вкладки: `mature` — выучено, не подсвечивается (М8). */
export interface KnownLemma {
	lemma: string;
	/** Язык профиля (Я7b); нет — английский. */
	learning?: LangCode;
	mature?: true;
}

/** Известное слово для оверлея: «+» не нужен; `mature` — без подсветки. */
export type KnownWord = Pick<SavedWord, "lemmas"> & {
	mature?: true;
	/** Язык профиля Words (Я7b): горит только на дорожке этого языка. Нет — английский. */
	learning?: LangCode;
};

/** Известные слова языка дорожки (Я7b). */
export const knownOfLang = (
	known: readonly KnownWord[],
	lang: LangCode,
): KnownWord[] => known.filter((word) => (word.learning ?? "en") === lang);

/** Сводка последнего импорта: строка статуса в панели и сигнал вкладкам. */
export interface KnownSummary {
	words: number;
	expressions: number;
	file: string;
	at: number;
	/** Время `Library.json` у списка из Words через мост; у списка из файла его нет. */
	changedAt?: string;
	/** Версия сверки коллекции с Words (`SYNC_VERSION`): другая — снимок берём заново. */
	syncVersion?: number;
	/** Язык значений профиля (27h): сменился — снимок берём заново. Нет — русский. */
	native?: LangCode;
	/** Изучаемые языки сверки (Я7b): сменились — снимок берём заново. Нет — английский. */
	learnings?: LangCode[];
}

/**
 * Растёт, когда сверка со снимком Words начинает делать больше: 1 — удалённое в Words уходит из
 * коллекции (06.11.2026); 2 — стадии слов, выученные не подсвечиваются (М8, 27.11.2026); 3 — профили всех
 * изучаемых языков (Я7b, 07.12.2026). Сводка со старой версией — повод взять снимок, даже если Words не менялся.
 */
export const SYNC_VERSION = 3;

export const isKnownSummary = (v: unknown): v is KnownSummary =>
	typeof v === "object" && v !== null && "file" in v && "words" in v;

/** Минимум из words.json, нужный для импорта. */
export interface KnownPack {
	profiles: { id: string; learningCode: string; nativeCode: string }[];
	decks: { id: string; name: string }[];
	entries: {
		profileID: string;
		deckID?: string;
		term: string;
		kind?: string;
		/** Стадия в Words (с 24a, BRIDGE.md): `new`, `learning`, `known`; Words 1.x не шлёт. */
		stage?: string;
	}[];
}

export interface KnownStore {
	knownLemmas(): Promise<KnownLemma[]>;
}

export interface KnownImport {
	importKnown(terms: KnownTerms, file: string): Promise<KnownSummary>;
}

const MAX_WORDS = 4;
const LEADING = new Set(["to", "a", "an", "the"]);

/**
 * Термин из Words как слово или выражение для подсветки; пусто — пропуск. Артикль языка впереди
 * («die Zeile», «l'homme») или после запятой («Zeile, die») — не часть слова (Я7b).
 */
export function knownTerm(term: string, lang: LangCode = "en"): string {
	const lead = lang === "en" ? LEADING : articlesOf(lang);
	let text = term
		.replace(/\([^)]*\)/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/[.!?,;:…]+$/, "")
		.trim();
	const tail = /^(.+?),\s*(\S+)$/.exec(text);
	if (tail && lang !== "en" && lead.has((tail[2] ?? "").toLowerCase()))
		text = tail[1] ?? text;
	const parts = text.split(" ");
	if (parts.length >= 2 && lead.has((parts[0] ?? "").toLowerCase()))
		return parts.slice(1).join(" ");
	const lower = text.toLowerCase();
	for (const article of lead)
		if (
			article.endsWith("'") &&
			lower.startsWith(article) &&
			text.length > article.length
		)
			return text.slice(article.length);
	return text;
}

/** Профиль пары «изучаемый → значения» словами для ошибки: English → Russian, английский → русский. */
function pairName(learning: LangCode, native: LangCode): [string, string] {
	const ru = (code: LangCode) => langName(code, "ru").toLocaleLowerCase("ru");
	return [
		`${langName(learning, "en")} → ${langName(native, "en")}`,
		`${ru(learning)} → ${ru(native)}`,
	];
}

/** Слова и выражения профиля `learning → native` (по умолчанию en→ru), как их подсвечивать. */
export function knownTerms(
	pack: KnownPack,
	options: {
		allowEmpty?: boolean;
		native?: LangCode;
		learning?: LangCode;
	} = {},
): KnownTerms {
	const native = options.native ?? "ru";
	const learning = options.learning ?? "en";
	const profiles = new Set(
		pack.profiles
			.filter((p) => p.learningCode === learning && p.nativeCode === native)
			.map((p) => p.id),
	);
	if (!profiles.size) {
		const [en, ru] = pairName(learning, native);
		throw new Error(
			native === "ru"
				? t(`The pack has no ${en} profile`, `В пакете нет профиля ${ru}`)
				: t(`Words has no ${en} profile`, `В Words нет профиля ${ru}`),
		);
	}
	const hear = new Set(
		pack.decks.filter((d) => d.name.endsWith(HEAR_SUFFIX)).map((d) => d.id),
	);
	const seen = new Set<string>();
	const out: KnownTerms = { words: [], expressions: [] };
	// Термин выучен, только если выучены все его записи (одно слово бывает в двух колодах).
	const mature = new Map<string, boolean>();
	for (const entry of pack.entries) {
		if (!profiles.has(entry.profileID)) continue;
		if (entry.kind === "phrase") continue;
		if (entry.deckID && hear.has(entry.deckID)) continue;
		const term = knownTerm(entry.term, learning);
		if (!term) continue;
		const count = term.split(" ").length;
		if (count > MAX_WORDS) continue;
		const key = dictKey(term);
		const known = entry.stage === "known";
		if (seen.has(key)) {
			if (!known) mature.set(key, false);
			continue;
		}
		if (count === 1 && functionWord(key, learning)) continue;
		seen.add(key);
		mature.set(key, known);
		(count === 1 ? out.words : out.expressions).push(term);
	}
	const learned = [...out.words, ...out.expressions].filter((term) =>
		mature.get(dictKey(term)),
	);
	if (learned.length) out.mature = learned;
	if (!options.allowEmpty && !out.words.length && !out.expressions.length)
		throw new Error(
			t(
				"The pack has no words to highlight",
				"В пакете нет слов для подсветки",
			),
		);
	return out;
}

/** Написания снимка в нижнем регистре по изучаемым языкам (Я7b): только языки с профилем. */
export type PresentByLang = Partial<Record<LangCode, ReadonlySet<string>>>;

/** Известные слова по изучаемым языкам (Я7b): язык — профиль `learning → native` в Words. */
export type KnownByLang = Partial<Record<LangCode, KnownTerms>>;

/**
 * Слова профилей всех изучаемых языков (Я7b). Язык без профиля пропускается — профиль появится в
 * Words с первым словом (решение пользователя 07.12.2026); нет профиля ни у одного языка — ошибка
 * первого, как раньше у одного английского.
 */
export function knownByLang(
	pack: KnownPack,
	options: {
		learnings: readonly LangCode[];
		native?: LangCode;
		allowEmpty?: boolean;
	},
): KnownByLang {
	const native = options.native ?? "ru";
	const learnings: readonly LangCode[] = options.learnings.length
		? options.learnings
		: ["en"];
	const present = learnings.filter((learning) =>
		pack.profiles.some(
			(p) => p.learningCode === learning && p.nativeCode === native,
		),
	);
	// Ни одного профиля — та же ошибка, что и раньше.
	if (!present.length)
		knownTerms(pack, { native, learning: learnings[0] ?? "en" });
	const out: KnownByLang = {};
	for (const learning of present)
		out[learning] = knownTerms(pack, { native, learning, allowEmpty: true });
	if (
		!options.allowEmpty &&
		Object.values(out).every((t) => !t?.words.length && !t?.expressions.length)
	)
		throw new Error(
			t(
				"The pack has no words to highlight",
				"В пакете нет слов для подсветки",
			),
		);
	return out;
}

/**
 * Леммы термина. Слово, которое само лемма, остаётся собой: учу «left» — не «leave». У другого
 * языка слова нет в словаре (или словаря нет) — горит само слово (Я7b).
 */
export function knownLemmas(
	term: string,
	entries: readonly DictEntry[],
	lang: LangCode = "en",
): string[] {
	const key = dictKey(term);
	const service = (word: string) => functionWord(word, lang);
	if (key.includes(" ")) return termLemmas(term, entries);
	if (
		(lang === "en" && contraction(key)) ||
		entries.some((entry) => entry.lemma === key)
	)
		return service(key) ? [] : [key];
	const lemmas = termLemmas(term, entries).filter((lemma) => !service(lemma));
	return lemmas.length || lang === "en" ? lemmas : [key];
}

/**
 * Строки `known`; одинаковая лемма у двух терминов — побеждает первый, но невыученный сильнее
 * выученного: лемма горит, если её ещё учат хоть в одном термине.
 */
export function knownRows(
	terms: KnownTerms,
	found: Record<string, DictEntry[]>,
	now: number,
	learning: LangCode = "en",
): KnownRow[] {
	const mature = new Set(terms.mature ?? []);
	const rows = new Map<string, KnownRow>();
	for (const term of [...terms.words, ...terms.expressions])
		for (const lemma of knownLemmas(term, found[term] ?? [], learning)) {
			const old = rows.get(lemma);
			if (old && !(old.mature && !mature.has(term))) continue;
			rows.set(lemma, {
				learning,
				lemma,
				term,
				source: "words",
				importedAt: now,
				...(mature.has(term) && { mature: true as const }),
			});
		}
	return [...rows.values()];
}

/** Леммы выученных в Words слов (М8). */
export const learnedLemmas = (known: readonly KnownWord[]): Set<string> =>
	new Set(known.filter((word) => word.mature).flatMap((word) => word.lemmas));

/** Отмечено в Words EX, но в Words уже выучено (все леммы): не подсвечивается (М8). */
export const isLearned = (
	word: Pick<SavedWord, "lemmas">,
	learned: ReadonlySet<string>,
): boolean =>
	word.lemmas.length > 0 && word.lemmas.every((lemma) => learned.has(lemma));

/**
 * Подсвечиваемые слова реплики (F2, М8): коллекция и известные из Words, кроме выученных в Words.
 * Слово, отмеченное в Words EX и уже выученное в Words, тоже гаснет.
 */
export function litWords(
	saved: readonly Pick<SavedWord, "lemmas">[],
	known: readonly KnownWord[],
): Pick<SavedWord, "lemmas">[] {
	const learned = learnedLemmas(known);
	return [
		...(learned.size ? saved.filter((w) => !isLearned(w, learned)) : saved),
		...known.filter((word) => !word.mature),
	];
}

/** Известные слова вкладки: сигнал для подсветки. */
export function createKnown(deps: { store: KnownStore }) {
	const words = signal<readonly KnownWord[]>([]);
	const refresh = () =>
		deps.store.knownLemmas().then(
			(rows) => {
				words.value = rows.map(({ lemma, mature, learning }) => ({
					lemmas: [lemma],
					...(mature && { mature }),
					...(learning && learning !== "en" && { learning }),
				}));
			},
			(error: unknown) =>
				console.warn("[Words EX] известные слова не прочитались", error),
		);
	void refresh();
	return {
		words: words as ReadonlySignal<readonly KnownWord[]>,
		refresh,
	};
}
