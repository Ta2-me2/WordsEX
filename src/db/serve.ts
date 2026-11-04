import { browser } from "#imports";
import { KNOWN_KEY, PEEKS_AT_KEY, WORDS_AT_KEY } from "../adapters/settings";
import type { KnownSummary } from "../core/known";
import { lookupWord } from "./dictionary";
import {
	addWord,
	collectExport,
	deleteWord,
	getAudio,
	getExplanation,
	getLookup,
	getTrack,
	getTranslation,
	getVideo,
	importKnown,
	knownLemmas,
	markExported,
	notePeek,
	openVideo,
	peeksOf,
	putExplanation,
	putLookup,
	putPrepared,
	putTrack,
	putTranslated,
	recentVideos,
	refineWord,
	savedWords,
	setPeekSelected,
	updateWordMeaning,
	usageOf,
	wordsOf,
} from "./library";
import {
	CHANNEL,
	clipsToWire,
	clipToWire,
	type DbRequest,
	type DbResponse,
} from "./messages";
import type { WordsDb } from "./schema";

/** Статьи словаря для слов реплики одним запросом (F5): `{ ran: [run] }`. */
export async function lookupWords(db: WordsDb, words: string[]) {
	const unique = [...new Set(words)];
	const found = await Promise.all(unique.map((word) => lookupWord(db, word)));
	return Object.fromEntries(unique.map((word, i) => [word, found[i]]));
}

// Слова изменились: вкладки и панель видят ключ в `storage.local` и перечитывают их.
export const wordsChanged = () =>
	browser.storage.local.set({ [WORDS_AT_KEY]: Date.now() });

// Дневник изменился: панель видит ключ в `storage.local` и перечитывает его.
export const peeksChanged = () =>
	browser.storage.local.set({ [PEEKS_AT_KEY]: Date.now() });

async function handle(
	db: WordsDb,
	req: DbRequest,
	dictionary: Promise<unknown>,
): Promise<unknown> {
	// Словарь ещё грузится при первом запуске — ждём его, а не отвечаем «нет в словаре».
	if (req.op === "lookupWords") {
		await dictionary;
		return lookupWords(db, req.words);
	}
	if (req.op === "knownLemmas") return knownLemmas(db);
	if (req.op === "importKnown") {
		await dictionary;
		await importKnown(db, req.terms);
		const summary: KnownSummary = {
			words: req.terms.words.length,
			expressions: req.terms.expressions.length,
			file: req.file,
			at: Date.now(),
		};
		await browser.storage.local.set({ [KNOWN_KEY]: summary });
		return summary;
	}
	if (req.op === "openVideo") return void (await openVideo(db, req.meta));
	if (req.op === "getVideo") return getVideo(db, req.key);
	if (req.op === "usageOf") return usageOf(db, req.videoKey);
	if (req.op === "getTrack") return getTrack(db, req.key);
	if (req.op === "putTrack") return putTrack(db, req.track);
	if (req.op === "getTranslation") return getTranslation(db, req.key);
	if (req.op === "putPrepared") return putPrepared(db, req.head, req.prep);
	if (req.op === "putTranslated")
		return putTranslated(db, req.head, req.byCue, req.batch);
	if (req.op === "getLookup") return getLookup(db, req.key);
	if (req.op === "putLookup") return putLookup(db, req.row);
	if (req.op === "getExplanation") return getExplanation(db, req.key);
	if (req.op === "putExplanation") return putExplanation(db, req.row);
	if (req.op === "savedWords") return savedWords(db);
	if (req.op === "wordsOf") return wordsOf(db, req.videoKey);
	if (req.op === "recentVideos") return recentVideos(db, req.limit);
	if (req.op === "addWord") {
		await addWord(db, req.row);
		return wordsChanged();
	}
	if (req.op === "updateWord") {
		await updateWordMeaning(db, req.id, req.meaning);
		return wordsChanged();
	}
	if (req.op === "refineWord") {
		await refineWord(db, req.id, req.from, req.patch);
		return wordsChanged();
	}
	if (req.op === "deleteWord") {
		await deleteWord(db, req.id);
		return wordsChanged();
	}
	if (req.op === "peeksOf") return peeksOf(db, req.videoKey);
	if (req.op === "notePeek") {
		await notePeek(db, req.peek);
		return peeksChanged();
	}
	if (req.op === "setPeekSelected") {
		await setPeekSelected(db, req.key, req.selected);
		return peeksChanged();
	}
	if (req.op === "exportDraft") {
		const draft = await collectExport(db, req.videoKey, req.all);
		return draft && { ...draft, clips: clipsToWire(draft.clips) };
	}
	if (req.op === "audioClip") {
		const row = await getAudio(db, req.key);
		return row && clipToWire(row);
	}
	if (req.op === "markExported") {
		await markExported(db, req.wordIds, req.peekKeys);
		await Promise.all([wordsChanged(), peeksChanged()]);
		return undefined;
	}
	// Контент-скрипт новее фона (Chrome держит старый service worker): говорим прямо, а не пишем мусор.
	throw new Error(
		`фон не знает операцию «${(req as { op: string }).op}»: перезагрузите расширение`,
	);
}

/** В фоне: отвечает на запросы контент-скриптов. `dictionary` — загрузка словаря в IndexedDB. */
export function serveDb(db: WordsDb, dictionary: Promise<unknown>) {
	browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
		const req = msg as DbRequest | undefined;
		if (req?.channel !== CHANNEL) return;
		handle(db, req, dictionary).then(
			(value) => sendResponse({ ok: true, value } satisfies DbResponse),
			(error: unknown) =>
				sendResponse({ ok: false, error: String(error) } satisfies DbResponse),
		);
		return true;
	});
}
