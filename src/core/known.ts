import { type ReadonlySignal, signal } from "@preact/signals";
import { type SavedWord, termLemmas } from "./collection";
import { contraction, type DictEntry, dictKey } from "./dictionary";
import { functionWord } from "./function-words";
import { t } from "./i18n";
import { HEAR_SUFFIX } from "./video";

// Импорт из Words (F10): слова, которые уже учатся в Words, подсвечиваются в субтитрах.

/** Строка `known` (SPEC §5). Выражение — `lemma` с пробелом. */
export interface KnownRow {
	lemma: string;
	term: string;
	source: "words";
	importedAt: number;
}

export interface KnownTerms {
	words: string[];
	expressions: string[];
}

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
	native?: "en";
}

/**
 * Растёт, когда сверка со снимком Words начинает делать больше: 1 — удалённое в Words уходит из
 * коллекции (06.11.2026). Сводка со старой версией — повод взять снимок, даже если Words не менялся.
 */
export const SYNC_VERSION = 1;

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
	}[];
}

export interface KnownStore {
	knownLemmas(): Promise<string[]>;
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

/** Слова и выражения профиля en→ru, как их подсвечивать. */
export function knownTerms(
	pack: KnownPack,
	options: { allowEmpty?: boolean; native?: "ru" | "en" } = {},
): KnownTerms {
	const native = options.native ?? "ru";
	const profiles = new Set(
		pack.profiles
			.filter((p) => p.learningCode === "en" && p.nativeCode === native)
			.map((p) => p.id),
	);
	if (!profiles.size)
		throw new Error(
			native === "ru"
				? t(
						"The pack has no English → Russian profile",
						"В пакете нет профиля английский → русский",
					)
				: t(
						"Words has no English → English profile",
						"В Words нет профиля английский → английский",
					),
		);
	const hear = new Set(
		pack.decks.filter((d) => d.name.endsWith(HEAR_SUFFIX)).map((d) => d.id),
	);
	const seen = new Set<string>();
	const out: KnownTerms = { words: [], expressions: [] };
	for (const entry of pack.entries) {
		if (!profiles.has(entry.profileID)) continue;
		if (entry.kind === "phrase") continue;
		if (entry.deckID && hear.has(entry.deckID)) continue;
		const term = knownTerm(entry.term);
		if (!term) continue;
		const count = term.split(" ").length;
		if (count > MAX_WORDS) continue;
		const key = dictKey(term);
		if (seen.has(key)) continue;
		if (count === 1 && functionWord(key)) continue;
		seen.add(key);
		(count === 1 ? out.words : out.expressions).push(term);
	}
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

/** Строки `known`; одинаковая лемма у двух терминов — побеждает первый. */
export function knownRows(
	terms: KnownTerms,
	found: Record<string, DictEntry[]>,
	now: number,
): KnownRow[] {
	const rows = new Map<string, KnownRow>();
	for (const term of [...terms.words, ...terms.expressions])
		for (const lemma of knownLemmas(term, found[term] ?? []))
			if (!rows.has(lemma))
				rows.set(lemma, { lemma, term, source: "words", importedAt: now });
	return [...rows.values()];
}

/** Известные слова вкладки: сигнал для подсветки. */
export function createKnown(deps: { store: KnownStore }) {
	const words = signal<readonly Pick<SavedWord, "lemmas">[]>([]);
	const refresh = () =>
		deps.store.knownLemmas().then(
			(lemmas) => {
				words.value = lemmas.map((lemma) => ({ lemmas: [lemma] }));
			},
			(error: unknown) =>
				console.warn("[Words EX] известные слова не прочитались", error),
		);
	void refresh();
	return {
		words: words as ReadonlySignal<readonly Pick<SavedWord, "lemmas">[]>,
		refresh,
	};
}
