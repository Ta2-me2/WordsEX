import { randomUUID } from "node:crypto";

// Образцы `snapshot` для поддельного посредника: форма `KnownPack` (src/core/known.ts).

export interface FakeSnapshot {
	changedAt: string;
	profiles: { id: string; learningCode: string; nativeCode: string }[];
	decks: { id: string; name: string }[];
	entries: {
		profileID: string;
		deckID?: string;
		term: string;
		kind?: string;
		stage?: "new" | "learning" | "known";
	}[];
}

/**
 * Маленький образец: профиль en→ru — два изучаемых слова, выражение и два служебных; профиль de→ru
 * (Я7b) — существительные с артиклем впереди и после запятой, глагол, служебное слово.
 */
export function smallSnapshot(at = "2026-11-04T12:00:00Z"): FakeSnapshot {
	const profileID = randomUUID();
	const deckID = randomUUID();
	const german = randomUUID();
	const germanDeck = randomUUID();
	return {
		changedAt: at,
		profiles: [
			{ id: profileID, learningCode: "en", nativeCode: "ru" },
			{ id: german, learningCode: "de", nativeCode: "ru" },
		],
		decks: [
			{ id: deckID, name: "Сериал › S01E01" },
			{ id: germanDeck, name: "Deutsch mit Anna › Ein Tag in Berlin" },
		],
		entries: [
			...["curmudgeonly", "bamboozle", "give up", "the", "run"].map((term) => ({
				profileID,
				deckID,
				term,
			})),
			...["die Zeile", "Haus, das", "machen", "der"].map((term) => ({
				profileID: german,
				deckID: germanDeck,
				term,
			})),
		],
	};
}

/** `n` записей: профиль en→ru и лишний en→de; каждая 10-я — выражение, 50-я — «на слух», 100-я — фраза. */
export function syntheticSnapshot(
	n: number,
	at = "2026-11-04T12:00:00Z",
): FakeSnapshot {
	const ru = randomUUID();
	const de = randomUUID();
	const plain = randomUUID();
	const hear = randomUUID();
	const entries: FakeSnapshot["entries"] = [];
	for (let i = 0; i < n; i++) {
		const entry: FakeSnapshot["entries"][number] = {
			profileID: ru,
			deckID: i % 50 === 0 ? hear : plain,
			term: i % 10 === 0 ? `word${i} phrase${i}` : `word${i}`,
		};
		if (i % 100 === 0) entry.kind = "phrase";
		entries.push(entry);
	}
	return {
		changedAt: at,
		profiles: [
			{ id: ru, learningCode: "en", nativeCode: "ru" },
			{ id: de, learningCode: "en", nativeCode: "de" },
		],
		decks: [
			{ id: plain, name: "Сериал › S01E01" },
			{ id: hear, name: "Сериал › S01E01 · на слух" },
		],
		entries,
	};
}
