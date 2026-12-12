import { browser } from "#imports";
import { KNOWN_KEY, PEEKS_AT_KEY, WORDS_AT_KEY } from "../adapters/settings";
import type { DictState } from "../core/dict-state";
import { type DictEntry, lookup } from "../core/dictionary";
import { meaningsLang } from "../core/i18n";
import {
	type KnownByLang,
	type KnownSummary,
	type KnownTerms,
	SYNC_VERSION,
} from "../core/known";
import type { LangCode } from "../core/languages";
import { fixOcr } from "../core/ocr";
import {
	dictionaryReader,
	langDictionaryReader,
	langDictionaryVersion,
	lookupWord,
} from "./dictionary";
import {
	addWord,
	collectExport,
	collectSubtitles,
	deleteWord,
	getAudio,
	getExplanation,
	getLookup,
	getPractice,
	getTrack,
	getTranslation,
	getVideo,
	importKnown,
	knownLemmas,
	markExported,
	notePeek,
	openVideo,
	patchPractice,
	peeksOf,
	putExplanation,
	putLookup,
	putPrepared,
	putTrack,
	putTranslated,
	recentVideos,
	refineWord,
	renameVideo,
	savedWords,
	setPeekSelected,
	setVideoOffset,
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
import { markReady } from "./outbox";
import type { WordsDb } from "./schema";

/**
 * Статьи словаря для слов реплики одним запросом (F5): `{ ran: [run] }`. `lang` — язык дорожки
 * (Я6): его словарь, а пока он не загружен (нет записи `meta`) — `{}` без ожидания.
 */
export async function lookupWords(
	db: WordsDb,
	words: string[],
	lang: LangCode = "en",
): Promise<Record<string, DictEntry[]>> {
	const unique = [...new Set(words)];
	let find = (word: string) => lookupWord(db, word);
	if (lang !== "en") {
		if (!(await langDictionaryVersion(db, lang))) return {};
		const reader = langDictionaryReader(db, lang);
		find = (word) => lookup(reader, word, lang);
	}
	const found = await Promise.all(unique.map(find));
	return Object.fromEntries(unique.map((word, i) => [word, found[i] ?? []]));
}

/** Словари языков в фоне (Я6): загрузка по первому видео на языке. */
export interface LangDictService {
	ensure(lang: LangCode): Promise<DictState>;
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
	onVideoOpen?: () => void,
	onOutbox?: () => void,
	langDicts?: LangDictService,
): Promise<unknown> {
	// Словарь ещё грузится при первом запуске — ждём его, а не отвечаем «нет в словаре». Словарь
	// языка не ждём: попап пока показывает строку Chrome и прогресс (Я6).
	if (req.op === "lookupWords") {
		if (!req.lang || req.lang === "en") await dictionary;
		return lookupWords(db, req.words, req.lang);
	}
	if (req.op === "ensureDict")
		return langDicts ? langDicts.ensure(req.lang) : { state: "none" };
	if (req.op === "knownLemmas") return knownLemmas(db);
	// Чистка OCR ищет слова в словаре: ждём его, как `lookupWords` (F1).
	if (req.op === "fixOcr") {
		await dictionary;
		return fixOcr(req.cues, dictionaryReader(db));
	}
	if (req.op === "importKnown")
		return saveKnown(db, dictionary, req.terms, req.file);
	if (req.op === "openVideo") {
		await openVideo(db, req.meta);
		onVideoOpen?.();
		return undefined;
	}
	if (req.op === "getVideo") return getVideo(db, req.key);
	if (req.op === "renameVideo") return renameVideo(db, req.key, req.names);
	if (req.op === "setVideoOffset") return setVideoOffset(db, req.key, req.ms);
	if (req.op === "usageOf") return usageOf(db, req.videoKey);
	if (req.op === "getPractice") return getPractice(db, req.key);
	if (req.op === "patchPractice") return patchPractice(db, req.key, req.patch);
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
		onOutbox?.();
		return wordsChanged();
	}
	if (req.op === "wordReady") {
		await markReady(db, req.id, Date.now());
		onOutbox?.();
		return undefined;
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
	// Зелёные слова ищутся по словарю: ждём его, как и `lookupWords`.
	if (req.op === "subtitlesDraft") {
		await dictionary;
		return collectSubtitles(db, req.videoKey, meaningsLang.peek());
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

/**
 * Список известных слов целиком (F10): из файла или из Words через мост. Сводка в `KNOWN_KEY` —
 * сигнал вкладкам перечитать леммы; `changedAt` — только у списка из Words.
 */
export async function saveKnown(
	db: WordsDb,
	dictionary: Promise<unknown>,
	terms: KnownTerms | KnownByLang,
	file: string,
	changedAt?: string,
	native: LangCode = "ru",
	/** Сверка по изучаемым языкам (Я7b): они — в сводку; словарь языка — дождаться перед леммами. */
	langs?: {
		learnings: readonly LangCode[];
		ready(lang: LangCode): Promise<unknown>;
	},
): Promise<KnownSummary> {
	await dictionary;
	const byLang: KnownByLang =
		"words" in terms && Array.isArray(terms.words)
			? { en: terms as KnownTerms }
			: (terms as KnownByLang);
	await importKnown(db, byLang, Date.now(), async (lang, words) => {
		if (lang !== "en") await langs?.ready(lang);
		return lookupWords(db, words, lang);
	});
	const lists = Object.values(byLang) as KnownTerms[];
	const learnings = langs?.learnings ?? ["en"];
	const summary: KnownSummary = {
		words: lists.reduce((sum, list) => sum + list.words.length, 0),
		expressions: lists.reduce((sum, list) => sum + list.expressions.length, 0),
		file,
		at: Date.now(),
		...(changedAt && { changedAt, syncVersion: SYNC_VERSION }),
		...(native !== "ru" && { native }),
		...(learnings.join() !== "en" && { learnings: [...learnings] }),
	};
	await browser.storage.local.set({ [KNOWN_KEY]: summary });
	return summary;
}

/** В фоне: отвечает на запросы контент-скриптов. `dictionary` — загрузка словаря в IndexedDB. */
export function serveDb(
	db: WordsDb,
	dictionary: Promise<unknown>,
	onVideoOpen?: () => void,
	onOutbox?: () => void,
	langDicts?: LangDictService,
) {
	browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
		const req = msg as DbRequest | undefined;
		if (req?.channel !== CHANNEL) return;
		handle(db, req, dictionary, onVideoOpen, onOutbox, langDicts).then(
			(value) => sendResponse({ ok: true, value } satisfies DbResponse),
			(error: unknown) =>
				sendResponse({ ok: false, error: String(error) } satisfies DbResponse),
		);
		return true;
	});
}
