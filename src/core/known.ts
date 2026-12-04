import { type ReadonlySignal, signal } from "@preact/signals";
import { type SavedWord, termLemmas } from "./collection";
import { contraction, type DictEntry, dictKey } from "./dictionary";
import { functionWord } from "./function-words";
import { t } from "./i18n";
import { type LangCode, langName } from "./languages";
import { HEAR_SUFFIX } from "./video";

// Импорт из Words (F10): слова, которые уже учатся в Words, подсвечиваются в субтитрах.

/** Строка `known` (SPEC §5). Выражение — `lemma` с пробелом. */
export interface KnownRow {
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
	mature?: true;
}

/** Известное слово для оверлея: «+» не нужен; `mature` — без подсветки. */
export type KnownWord = Pick<SavedWord, "lemmas"> & { mature?: true };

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
}

/**
 * Растёт, когда сверка со снимком Words начинает делать больше: 1 — удалённое в Words уходит из
 * коллекции (06.11.2026); 2 — стадии слов, выученные не подсвечиваются (М8, 27.11.2026). Сводка со старой версией — повод взять снимок, даже если Words не менялся.
 */
export const SYNC_VERSION = 2;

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

/** Термин из Words как слово или выражение для подсветки; пусто — пропуск. */
export function knownTerm(term: string): string {
	let text = term
		.replace(/\([^)]*\)/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/[.!?,;:…]+$/, "")
		.trim();
	const parts = text.split(" ");
	if (parts.length >= 2 && LEADING.has((parts[0] ?? "").toLowerCase()))
		text = parts.slice(1).join(" ");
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
		const term = knownTerm(entry.term);
		if (!term) continue;
		const count = term.split(" ").length;
		if (count > MAX_WORDS) continue;
		const key = dictKey(term);
		const known = entry.stage === "known";
		if (seen.has(key)) {
			if (!known) mature.set(key, false);
			continue;
		}
		if (count === 1 && functionWord(key)) continue;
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

/** Леммы термина. Слово, которое само лемма, остаётся собой: учу «left» — не «leave». */
export function knownLemmas(
	term: string,
	entries: readonly DictEntry[],
): string[] {
	const key = dictKey(term);
	if (key.includes(" ")) return termLemmas(term, entries);
	if (contraction(key) || entries.some((entry) => entry.lemma === key))
		return functionWord(key) ? [] : [key];
	return termLemmas(term, entries).filter((lemma) => !functionWord(lemma));
}

/**
 * Строки `known`; одинаковая лемма у двух терминов — побеждает первый, но невыученный сильнее
 * выученного: лемма горит, если её ещё учат хоть в одном термине.
 */
export function knownRows(
	terms: KnownTerms,
	found: Record<string, DictEntry[]>,
	now: number,
): KnownRow[] {
	const mature = new Set(terms.mature ?? []);
	const rows = new Map<string, KnownRow>();
	for (const term of [...terms.words, ...terms.expressions])
		for (const lemma of knownLemmas(term, found[term] ?? [])) {
			const old = rows.get(lemma);
			if (old && !(old.mature && !mature.has(term))) continue;
			rows.set(lemma, {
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
				words.value = rows.map(({ lemma, mature }) => ({
					lemmas: [lemma],
					...(mature && { mature }),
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
