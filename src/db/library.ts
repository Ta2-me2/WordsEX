import { type AudioRow, audioPlan } from "../core/audio-plan";
import type { SavedWord, WordRefine, WordRow } from "../core/collection";
import type { NewPeek, PeekRow } from "../core/diary";
import { type DictEntry, dictKey } from "../core/dictionary";
import {
	type ExportClip,
	type ExportDraft,
	pickExport,
	toPhrase,
} from "../core/export";
import {
	isLearned,
	type KnownByLang,
	type KnownLemma,
	type KnownRow,
	type KnownTerms,
	knownRows,
	knownTerm,
	type PresentByLang,
} from "../core/known";
import { type LangCode, langOfTrackKey } from "../core/languages";
import { READY_DELAY_MS, removeItemOf } from "../core/outbox";
import {
	applyPatch,
	type PracticePatch,
	type PracticeRow,
} from "../core/practice/memory";
import type { ExplanationRow, LookupRow } from "../core/scene";
import {
	freshTerms,
	markedTerms,
	pickSubtitleTrack,
	type SubtitlesDraft,
	shiftLines,
	shiftTerms,
	subtitleLines,
	subtitleTokens,
	type TermToFind,
} from "../core/subtitles";
import type {
	BatchMark,
	CueTranslation,
	Prep,
	TranslationHead,
	TranslationRecord,
} from "../core/translation";
import { fixBreaks, recordLang } from "../core/translation";
import { sumUsage, type UsageRow, type UsageTotal } from "../core/usage";
import {
	type TrackRecord,
	type VideoMeta,
	type VideoNames,
	videoKey,
} from "../core/video";
import { lookupWord } from "./dictionary";
import type { VideoRow, WordsDb } from "./schema";

// Пустое не затирает заполненное: метаданные Netflix приходят частями (DOM — когда показана панель).
const filled = (meta: VideoMeta): Partial<VideoMeta> =>
	Object.fromEntries(
		Object.entries(meta).filter(
			([, v]) => v !== undefined && v !== "" && v !== 0,
		),
	);

/** Открыли видео: создаём запись или дополняем её, `lastOpenedAt` — сейчас. */
export function openVideo(
	db: WordsDb,
	meta: VideoMeta,
	now = Date.now(),
): Promise<VideoRow> {
	const key = videoKey(meta.platform, meta.videoId);
	return db.transaction("rw", db.videos, async () => {
		const old = await db.videos.get(key);
		const row: VideoRow = {
			...(old ?? meta),
			...filled(meta),
			key,
			lastOpenedAt: now,
		};
		// Названия поправлены в панели (Л6, DECISIONS п. 231): заголовок страницы их не затирает.
		if (old?.edited) keepNames(row, old);
		await db.videos.put(row);
		return row;
	});
}

function keepNames(row: VideoRow, old: VideoRow) {
	row.title = old.title;
	row.edited = true;
	delete row.show;
	delete row.season;
	delete row.episode;
	if (old.show !== undefined) row.show = old.show;
	if (old.season !== undefined) row.season = old.season;
	if (old.episode !== undefined) row.episode = old.episode;
}

/** Названия из панели «Серия» (Л6): дальше `openVideo` их не меняет. */
export function renameVideo(
	db: WordsDb,
	key: string,
	names: VideoNames,
): Promise<VideoRow> {
	return db.transaction("rw", db.videos, async () => {
		const old = await db.videos.get(key);
		if (!old) throw new Error("Видео не найдено");
		const row: VideoRow = { ...old, title: names.title, edited: true };
		delete row.show;
		delete row.season;
		delete row.episode;
		if (names.show !== undefined) row.show = names.show;
		if (names.season !== undefined) row.season = names.season;
		if (names.episode !== undefined) row.episode = names.episode;
		await db.videos.put(row);
		return row;
	});
}

/** Сдвиг субтитров (Л5) — копия привязки страницы для экспорта и пакетов Words (Л6, п. 232). */
export async function setVideoOffset(
	db: WordsDb,
	key: string,
	ms: number,
): Promise<void> {
	await db.videos
		.where("key")
		.equals(key)
		.modify((row) => {
			if (ms) row.offsetMs = ms;
			else delete row.offsetMs;
		});
}

export async function getVideo(
	db: WordsDb,
	key: string,
): Promise<VideoRow | null> {
	return (await db.videos.get(key)) ?? null;
}

/** Прогресс игры Practice (F16). */
export async function getPractice(
	db: WordsDb,
	key: string,
): Promise<PracticeRow | null> {
	return (await db.practice.get(key)) ?? null;
}

export function patchPractice(
	db: WordsDb,
	key: string,
	patch: PracticePatch,
	now = Date.now(),
): Promise<void> {
	return db.transaction("rw", db.practice, async () => {
		const old = (await db.practice.get(key)) ?? null;
		await db.practice.put(applyPatch(old, key, patch, now));
	});
}

export async function getTrack(
	db: WordsDb,
	key: string,
): Promise<TrackRecord | null> {
	return (await db.tracks.get(key)) ?? null;
}

export async function putTrack(db: WordsDb, track: TrackRecord) {
	await db.tracks.put(track);
}

export async function getTranslation(
	db: WordsDb,
	key: string,
): Promise<TranslationRecord | null> {
	const record = await db.translations.get(key);
	return record ? healed(record) : null;
}

// Переводы, сохранённые до правки 12.11.2026, могут нести буквальный «\n» (`fixBreaks`).
function healed(record: TranslationRecord): TranslationRecord {
	const broken = Object.entries(record.byCue).filter(([, t]) =>
		t.ru.includes("\\n"),
	);
	if (!broken.length) return record;
	const byCue = { ...record.byCue };
	for (const [id, t] of broken) byCue[id] = { ...t, ru: fixBreaks(t.ru) };
	return { ...record, byCue };
}

/** Пачка перевода сливается с записью: пачки приходят по одной, в любом порядке. */
export function putTranslated(
	db: WordsDb,
	head: TranslationHead,
	byCue: Record<string, CueTranslation>,
	batch: BatchMark,
): Promise<void> {
	return db.transaction("rw", db.translations, async () => {
		const old = await db.translations.get(head.key);
		const same = (b: BatchMark) =>
			b.range[0] === batch.range[0] && b.range[1] === batch.range[1];
		await db.translations.put({
			...old,
			...head,
			byCue: { ...old?.byCue, ...byCue },
			batches: [...(old?.batches.filter((b) => !same(b)) ?? []), batch],
		});
	});
}

/** Подготовка дорожки дополняет запись: переводы и пачки остаются как были. */
export function putPrepared(
	db: WordsDb,
	head: TranslationHead,
	prep: Prep,
): Promise<void> {
	return db.transaction("rw", db.translations, async () => {
		const old = await db.translations.get(head.key);
		await db.translations.put({
			byCue: {},
			batches: [],
			...old,
			...head,
			...prep,
		});
	});
}

/** Реальный запрос к LLM (F4): одна строка на запрос. */
export async function addUsage(db: WordsDb, row: UsageRow) {
	await db.usage.add(row);
}

/** Токены и цена серии: все запросы по её `videoKey`. */
export async function usageOf(
	db: WordsDb,
	videoKey: string,
): Promise<UsageTotal> {
	return sumUsage(await db.usage.where("videoKey").equals(videoKey).toArray());
}

/** Недавние видео, новые сверху (этап 12: сравнение провайдеров). */
export function recentVideos(db: WordsDb, limit = 50): Promise<VideoRow[]> {
	return db.videos.orderBy("lastOpenedAt").reverse().limit(limit).toArray();
}

/** Дорожки видео. */
export function tracksOf(
	db: WordsDb,
	videoKey: string,
): Promise<TrackRecord[]> {
	return db.tracks.where("videoKey").equals(videoKey).toArray();
}

/** Переводы дорожки всеми провайдерами и версиями промпта. */
/** Переводы дорожки; `lang` (27h) — только на этом языке значений. */
export async function translationsOf(
	db: WordsDb,
	trackKey: string,
	lang?: LangCode,
): Promise<TranslationRecord[]> {
	const all = await db.translations
		.where("trackKey")
		.equals(trackKey)
		.toArray();
	return (lang ? all.filter((record) => recordLang(record) === lang) : all).map(
		healed,
	);
}

/** Строки `usage` видео: по ним цена серии у каждого провайдера. */
export function usageRowsOf(
	db: WordsDb,
	videoKey: string,
): Promise<UsageRow[]> {
	return db.usage.where("videoKey").equals(videoKey).toArray();
}

/** Значение в сцене из кэша (F5, слой 2). */
export async function getLookup(
	db: WordsDb,
	key: string,
): Promise<LookupRow | null> {
	return (await db.lookups.get(key)) ?? null;
}

export async function putLookup(db: WordsDb, row: LookupRow) {
	await db.lookups.put(row);
}

/** Объяснение реплики из кэша (F13). */
export async function getExplanation(
	db: WordsDb,
	key: string,
): Promise<ExplanationRow | null> {
	return (await db.explanations.get(key)) ?? null;
}

export async function putExplanation(db: WordsDb, row: ExplanationRow) {
	await db.explanations.put(row);
}

export async function addWord(db: WordsDb, row: WordRow) {
	// Слово и его место в очереди отправки — вместе (М4); `readyAt` — страховка, см. READY_DELAY_MS.
	await db.transaction("rw", db.words, db.outbox, async () => {
		await db.words.add(row);
		await db.outbox.add({
			kind: "add",
			wordId: row.id,
			readyAt: Date.now() + READY_DELAY_MS,
		});
	});
}

/** Слова серии по ходу серии (F12). */
export const wordsOf = (db: WordsDb, videoKey: string): Promise<WordRow[]> =>
	db.words.where("videoKey").equals(videoKey).sortBy("startMs");

export async function updateWordMeaning(
	db: WordsDb,
	id: string,
	meaning: string,
) {
	await db.words.update(id, { meaning });
}

/** Ответ LLM о сохранённом слове. Значение уже не `from` — его поправили в панели, не трогаем. */
export async function refineWord(
	db: WordsDb,
	id: string,
	from: string,
	{ lemma, ...patch }: WordRefine,
) {
	await db.words
		.where("id")
		.equals(id)
		.filter((row) => row.meaning === from)
		.modify((row) => {
			Object.assign(row, patch);
			if (!row.lemmas.includes(lemma)) row.lemmas.push(lemma);
		});
}

/**
 * Удаляет слово и его клип, если им больше никто не пользуется (слово или фраза серии).
 * `inWords: false` — слова в Words уже нет: отмену туда не ставим.
 */
export function deleteWord(
	db: WordsDb,
	id: string,
	{ inWords = true }: { inWords?: boolean } = {},
): Promise<void> {
	return db.transaction(
		"rw",
		db.words,
		db.peeks,
		db.audio,
		db.outbox,
		db.knownWords,
		async () => {
			const row = await db.words.get(id);
			await db.words.delete(id);
			// Отмена в Words (М4): неотправленное слово гасит свой `add`; ушедшее — ставит `remove`.
			await db.outbox
				.where("wordId")
				.equals(id)
				.filter((task) => task.kind === "add" && !task.sending)
				.delete();
			if (inWords && row?.sentDeck && row.sentTerm) {
				await db.outbox.add({
					kind: "remove",
					wordId: id,
					item: removeItemOf(
						row.sentDeck,
						row.sentTerm,
						row.lang ?? "ru",
						row.learning,
					),
				});
				// Снимок Words мог уже принести это слово в `known` (после перезагрузки): гасим и его,
				// иначе оно горит зелёным до следующей сверки.
				const sent = dictKey(knownTerm(row.sentTerm, row.learning));
				await db.knownWords
					.where("learning")
					.equals(row.learning ?? "en")
					.filter((known) => dictKey(known.term) === sent)
					.delete();
			}
			const key = row?.audioKey;
			if (!key || !row) return;
			const used =
				(await db.words
					.where("videoKey")
					.equals(row.videoKey)
					.filter((other) => other.audioKey === key)
					.count()) +
				(await db.peeks
					.where("videoKey")
					.equals(row.videoKey)
					.filter((other) => other.audioKey === key)
					.count());
			if (!used) await db.audio.delete(key);
		},
	);
}

/**
 * Words — главный (решение пользователя 06.11.2026): слово ушло в Words, а в снимке его библиотеки
 * нет — его там удалили; убираем и из коллекции. Не трогаем слова в очереди отправки и
 * доставленные позже снимка (`exportedAt` после `changedAt`): снимок мог их ещё не видеть.
 * `present` — написания из снимка в нижнем регистре. Возвращает, сколько слов убрано.
 */
export async function forgetGoneFromWords(
	db: WordsDb,
	/**
	 * Написания по изучаемым языкам (Я7b): только языки, чей профиль есть в снимке. Слова языка без
	 * профиля не трогаем — Words ещё не создал его. Одно множество — английский профиль, как раньше.
	 */
	present: ReadonlySet<string> | PresentByLang,
	changedAt: number,
	/** Профиль снимка (27h): сверяем только слова, ушедшие в профиль этого языка. */
	native: LangCode = "ru",
): Promise<number> {
	const byLang: PresentByLang =
		present instanceof Set ? { en: present } : (present as PresentByLang);
	const queued = new Set(
		(await db.outbox.toArray()).flatMap((task) =>
			task.kind === "pack" ? task.wordIds : [task.wordId],
		),
	);
	const gone = (await db.words.toArray()).filter(
		(row) =>
			row.sentTerm !== undefined &&
			(row.lang ?? "ru") === native &&
			byLang[row.learning ?? "en"] !== undefined &&
			!byLang[row.learning ?? "en"]?.has(row.sentTerm.trim().toLowerCase()) &&
			!queued.has(row.id) &&
			(row.exportedAt ?? 0) < changedAt,
	);
	for (const row of gone) await deleteWord(db, row.id, { inWords: false });
	return gone.length;
}

/** Клип по ключу (F7: «Проиграть»). */
export async function getAudio(
	db: WordsDb,
	key: string,
): Promise<AudioRow | null> {
	return (await db.audio.get(key)) ?? null;
}

/** Все слова для вкладок: подсветка и ✓ в попапе. */
export async function savedWords(db: WordsDb): Promise<SavedWord[]> {
	const rows = await db.words.orderBy("createdAt").reverse().toArray();
	return rows.map(({ id, lemmas, learning }) => ({
		id,
		lemmas,
		...(learning !== "en" && { learning }),
	}));
}

/** Что уходит экспортом (F6, F7). Видео нет — `null`. */
export async function collectExport(
	db: WordsDb,
	videoKey: string,
	all = false,
): Promise<ExportDraft | null> {
	const video = await getVideo(db, videoKey);
	if (!video) return null;
	const pick = pickExport(
		await wordsOf(db, videoKey),
		await peeksOf(db, videoKey),
		all,
	);
	return draftOf(db, video, pick.words, pick.peeks);
}

/** Черновик пакета по готовому отбору: переводы фраз и клипы по `audioKey`. */
export async function draftOf(
	db: WordsDb,
	video: VideoRow,
	words: WordRow[],
	peeks: PeekRow[],
	/** Язык значений пакета (27h): перевод фраз — на нём. */
	lang: LangCode = "ru",
): Promise<ExportDraft> {
	const records = new Map<string, TranslationRecord[]>();
	for (const trackKey of new Set(peeks.map((peek) => peek.trackKey)))
		records.set(trackKey, await translationsOf(db, trackKey, lang));
	const audioKeys = [
		...new Set(
			[...words, ...peeks].flatMap((row) =>
				row.audioKey ? [row.audioKey] : [],
			),
		),
	];
	const clips: Record<string, ExportClip> = {};
	for (const row of await db.audio.bulkGet(audioKeys))
		if (row)
			clips[row.id] = {
				bytes: row.bytes,
				ext: row.ext,
				...(row.seconds !== undefined && { seconds: row.seconds }),
			};
	return {
		video,
		words,
		phrases: peeks.map((peek) =>
			toPhrase(peek, records.get(peek.trackKey) ?? []),
		),
		peekKeys: peeks.map((peek) => peek.key),
		clips,
	};
}

/** Статус ставим поимённо: то, что добавили во время экспорта, остаётся новым. */
export function markExported(
	db: WordsDb,
	wordIds: string[],
	peekKeys: string[],
	now = Date.now(),
): Promise<void> {
	return db.transaction("rw", db.words, db.peeks, async () => {
		await db.words.where("id").anyOf(wordIds).modify({ exportedAt: now });
		await db.peeks.where("key").anyOf(peekKeys).modify({ exportedAt: now });
	});
}

/** +1 фразе дневника (F7). Снятая галочка остаётся снятой, `firstAt` — первое нажатие. */
export function notePeek(
	db: WordsDb,
	peek: NewPeek,
	now = Date.now(),
): Promise<void> {
	const key = `${peek.videoKey}:${peek.cueId}`;
	return db.transaction("rw", db.peeks, async () => {
		const old = await db.peeks.get(key);
		await db.peeks.put(
			old
				? { ...old, ...peek, count: old.count + 1, lastAt: now }
				: { ...peek, key, count: 1, firstAt: now, lastAt: now, selected: true },
		);
	});
}

/** Дневник серии по ходу серии (F12). */
export const peeksOf = (db: WordsDb, videoKey: string): Promise<PeekRow[]> =>
	db.peeks.where("videoKey").equals(videoKey).sortBy("startMs");

export async function setPeekSelected(
	db: WordsDb,
	key: string,
	selected: boolean,
) {
	await db.peeks.update(key, { selected });
}

/** Клип записан: одна транзакция кладёт его и ставит `audioKey` перечисленным словам и фразам. */
export function saveClip(
	db: WordsDb,
	row: AudioRow,
	wordIds: string[],
	peekKeys: string[],
): Promise<void> {
	return db.transaction("rw", db.audio, db.words, db.peeks, async () => {
		await db.audio.add(row);
		await db.words.where("id").anyOf(wordIds).modify({ audioKey: row.id });
		await db.peeks.where("key").anyOf(peekKeys).modify({ audioKey: row.id });
	});
}

/** Реплики серии без клипа (F8). */
export async function audioPlanOf(db: WordsDb, videoKey: string) {
	return audioPlan(await wordsOf(db, videoKey), await peeksOf(db, videoKey));
}

/** Статьи терминов в словаре языка (Я7b): у английского — свой словарь, у других — словарь Я6. */
export type KnownFinder = (
	lang: LangCode,
	terms: string[],
) => Promise<Record<string, DictEntry[]>>;

const englishFinder =
	(db: WordsDb): KnownFinder =>
	async (_lang, terms) => {
		const found = await Promise.all(terms.map((term) => lookupWord(db, term)));
		return Object.fromEntries(terms.map((term, i) => [term, found[i] ?? []]));
	};

/**
 * Импорт из Words (F10): леммы по словарю языка, таблица заменяется целиком. Язык без словаря —
 * само слово (Я7b). `KnownTerms` без языка — английский профиль, как до Я7b.
 */
export async function importKnown(
	db: WordsDb,
	terms: KnownTerms | KnownByLang,
	now = Date.now(),
	find: KnownFinder = englishFinder(db),
): Promise<number> {
	const byLang: KnownByLang =
		"words" in terms && Array.isArray(terms.words)
			? { en: terms as KnownTerms }
			: (terms as KnownByLang);
	const rows: KnownRow[] = [];
	for (const [lang, list] of Object.entries(byLang) as [
		LangCode,
		KnownTerms,
	][]) {
		const all = [...new Set([...list.words, ...list.expressions])];
		const found = await find(lang, all);
		rows.push(...knownRows(list, found, now, lang));
	}
	await db.transaction("rw", db.knownWords, async () => {
		await db.knownWords.clear();
		await db.knownWords.bulkPut(rows);
	});
	return rows.length;
}

/** Леммы известных слов для подсветки на вкладках; выученные — с `mature` (М8), язык — с Я7b. */
export const knownLemmas = async (db: WordsDb): Promise<KnownLemma[]> =>
	(await db.knownWords.toArray()).map(({ lemma, mature, learning }) => ({
		lemma,
		...(mature && { mature }),
		...(learning !== "en" && { learning }),
	}));

/** Язык дорожки, которую возьмёт экспорт (Я8b): имя файла в панели до скачивания. */
export async function subtitleTrackLang(
	db: WordsDb,
	videoKey: string,
	langs?: readonly LangCode[],
): Promise<LangCode> {
	const video = await getVideo(db, videoKey);
	const track =
		video &&
		pickSubtitleTrack(await tracksOf(db, videoKey), video.durationMs, langs);
	return langOfTrackKey(track?.key ?? undefined) ?? "en";
}

/**
 * Субтитры серии для файлов (F11). Видео нет — `null`; дорожки нет — пустой список реплик.
 * Зелёные слова — как в оверлее: коллекция всех серий и известные из Words, по леммам словаря.
 */
export async function collectSubtitles(
	db: WordsDb,
	videoKey: string,
	/** Язык значений (27h): строка «перевода» в файлах — на нём. */
	lang: LangCode = "ru",
	opts: {
		/** Языки дорожки по порядку (Я8b, `exportLangs`); нет — английский. */
		langs?: readonly LangCode[];
		/** Статьи по словарю языка (Я6); нет — у неанглийской дорожки зелёные только по написанию. */
		find?(
			lang: LangCode,
			words: string[],
		): Promise<Record<string, DictEntry[]>>;
	} = {},
): Promise<SubtitlesDraft | null> {
	const video = await getVideo(db, videoKey);
	if (!video) return null;
	const track = pickSubtitleTrack(
		await tracksOf(db, videoKey),
		video.durationMs,
		opts.langs,
	);
	// Язык дорожки (Я8b): оригинал в имени файла, словарь и слова — его.
	const trackLang = langOfTrackKey(track?.key) ?? "en";
	const ofLang = (word: WordRow) => (word.learning ?? "en") === trackLang;
	const own = (await wordsOf(db, videoKey)).filter(ofLang);
	// Время в файлах — время видео: сдвиг своего файла (Л6).
	const shift = video.offsetMs ?? 0;
	const lines = track
		? shiftLines(
				subtitleLines(track, await translationsOf(db, track.key, lang)),
				shift,
			)
		: [];
	const tokens = subtitleTokens(lines);
	const found: Record<string, DictEntry[]> =
		trackLang === "en"
			? Object.fromEntries(
					await Promise.all(
						tokens.map(async (t) => [t, await lookupWord(db, t)] as const),
					),
				)
			: ((await opts.find?.(trackLang, tokens)) ?? {});
	// Известные: строка на лемму, у термина их может быть несколько. Выученные в Words не зелёные,
	// как в оверлее (М8): ни сами, ни отмеченные в Words EX.
	const known = new Map<string, string[]>();
	const learned = new Set<string>();
	// Известные — языка дорожки (Я7b).
	for (const row of await db.knownWords
		.where("learning")
		.equals(trackLang)
		.toArray())
		if (row.mature) learned.add(row.lemma);
		else known.set(row.term, [...(known.get(row.term) ?? []), row.lemma]);
	const terms: TermToFind[] = [
		// Коллекция — языка дорожки (Я8b): немецкое «die» не зелёное в английском файле.
		...(await db.words.toArray())
			.filter((word) => ofLang(word) && !isLearned(word, learned))
			.map(({ term, meaning, lemmas }) => ({
				term,
				meaning,
				lemmas,
			})),
		...[...known].map(([term, lemmas]) => ({ term, meaning: "", lemmas })),
	];
	return {
		video,
		trackId: track?.trackId ?? "",
		lines,
		marked: markedTerms(lines, found, terms),
		fresh: shiftTerms(freshTerms(own), shift),
		...(lang !== "ru" && { lang }),
		...(trackLang !== "en" && { trackLang }),
	};
}
