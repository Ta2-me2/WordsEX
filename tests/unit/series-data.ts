import type { WordRow } from "../../src/core/collection";
import {
	addWord,
	audioPlanOf,
	notePeek,
	putTranslated,
	saveClip,
	setPeekSelected,
} from "../../src/db/library";
import type { WordsDb } from "../../src/db/schema";

// Серия для тестов экспорта (ROADMAP, этап 20): 10 слов и 7 фраз дневника, из них 5 станут
// карточками: ещё одна реплика с отмеченным словом, ещё одна со снятой галочкой.

export const TERMS = [
	"obfuscate",
	"perfunctory",
	"sycophant",
	"recalcitrant",
	"quixotic",
	"ephemeral",
	"lugubrious",
	"mellifluous",
	"pugnacious",
	"garrulous",
];

export const wordRow = (patch: Partial<WordRow>): WordRow => ({
	id: "w",
	videoKey: "v",
	cueId: "0",
	startMs: 0,
	endMs: 2000,
	term: "term",
	lemmas: ["term"],
	meaning: "значение",
	generalMeanings: ["значение"],
	example: "An example.",
	exampleTranslation: "Пример.",
	learning: "en",
	createdAt: 1,
	...patch,
});

/** Записывает слова, фразы дневника и перевод фраз. Видео (`openVideo`) — на вызывающем. */
export async function seedSeries(
	db: WordsDb,
	videoKey: string,
	trackKey: string,
) {
	for (const [i, term] of TERMS.entries())
		await addWord(
			db,
			wordRow({
				id: `w${i}`,
				videoKey,
				cueId: String(i),
				startMs: i * 10_000,
				endMs: i * 10_000 + 2000,
				term,
				lemmas: [term],
				meaning: `значение ${term}`,
				generalMeanings: [`значение ${term}`],
				ipa: `/${term}/`,
				example: `He said ${term}.`,
				exampleTranslation: `Он сказал ${term}.`,
				createdAt: 1000 + i,
			}),
		);
	const peek = (cueId: string, startMs: number) =>
		notePeek(db, {
			videoKey,
			cueId,
			trackKey,
			text: `Phrase ${cueId}.`,
			startMs,
			endMs: startMs + 2000,
		});
	const byCue: Record<string, { ru: string; idioms: [] }> = {};
	for (let i = 1; i <= 5; i++) {
		await peek(`p${i}`, 200_000 + i * 10_000);
		byCue[`p${i}`] = { ru: `Фраза ${i}.`, idioms: [] };
	}
	// Реплика со словом `obfuscate` и реплика со снятой галочкой карточками не станут.
	await peek("0", 0);
	await peek("off", 400_000);
	await setPeekSelected(db, `${videoKey}:off`, false);
	await putTranslated(
		db,
		{
			key: `${trackKey}:p:m:1`,
			trackKey,
			provider: "p",
			model: "m",
			promptVersion: 1,
		},
		byCue,
		{ range: ["p1", "p5"], status: "done" },
	);
}

/**
 * Клип каждой реплике без звука, как после «Собрать аудио» (этап 23). Возвращает байты клипов по
 * `audioKey`; `bytesOf(i)` даёт содержимое i-го клипа.
 */
export async function seedClips(
	db: WordsDb,
	videoKey: string,
	bytesOf: (i: number) => Uint8Array = (i) => Uint8Array.of(i + 1, 2, 3, 4),
	ext: "m4a" | "wav" = "m4a",
) {
	const clips = new Map<string, Uint8Array>();
	const lines = await audioPlanOf(db, videoKey);
	for (const [i, line] of lines.entries()) {
		const id = `clip${i}`;
		const bytes = bytesOf(i);
		clips.set(id, bytes);
		await saveClip(
			db,
			{ id, bytes, ext, seconds: 1.5, createdAt: 1 },
			line.wordIds,
			line.peekKeys,
		);
	}
	return clips;
}
