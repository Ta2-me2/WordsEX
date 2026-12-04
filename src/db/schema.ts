import Dexie, { type EntityTable, type Table } from "dexie";
import type { AudioRow } from "../core/audio-plan";
import type { WordRow } from "../core/collection";
import type { PeekRow } from "../core/diary";
import type { DictEntry } from "../core/dictionary";
import type { KnownRow } from "../core/known";
import type { OutboxRow } from "../core/outbox";
import type { PracticeRow } from "../core/practice/memory";
import type { ExplanationRow, LookupRow } from "../core/scene";
import type { TranslationRecord } from "../core/translation";
import type { UsageRow } from "../core/usage";
import type { TrackRecord, VideoMeta } from "../core/video";

export interface VideoRow extends VideoMeta {
	/** `platform:videoId` */
	key: string;
	lastOpenedAt: number;
}

export type WordsDb = Dexie & {
	videos: EntityTable<VideoRow, "key">;
	tracks: EntityTable<TrackRecord, "key">;
	translations: EntityTable<TranslationRecord, "key">;
	usage: EntityTable<UsageRow, "id">;
	dictionary: EntityTable<DictEntry, "lemma">;
	forms: EntityTable<FormRow, "form">;
	meta: EntityTable<MetaRow, "key">;
	lookups: EntityTable<LookupRow, "key">;
	explanations: EntityTable<ExplanationRow, "key">;
	words: EntityTable<WordRow, "id">;
	peeks: EntityTable<PeekRow, "key">;
	audio: EntityTable<AudioRow, "id">;
	known: EntityTable<KnownRow, "lemma">;
	practice: EntityTable<PracticeRow, "key">;
	/** Не `EntityTable`: запись — объединение, у `EntityTable` оно не вставляется. */
	outbox: Table<OutboxRow, number, OutboxRow>;
};

/** Словоформа и её леммы: `left → [leave]`. */
export interface FormRow {
	form: string;
	lemmas: string[];
}

/** Служебные записи БД. `dictionary` — какая версия словаря загружена и когда. */
export interface MetaRow {
	key: string;
	version: string;
	loadedAt: number;
	rows: number;
}

/**
 * IndexedDB расширения (SPEC §5). Живёт в фоне: контент-скрипт видит IndexedDB сайта.
 * Схема растёт новыми версиями по этапам, старые версии не переписываем.
 */
export function openDb(name = "words-ex"): WordsDb {
	const db = new Dexie(name) as WordsDb;
	db.version(1).stores({
		videos: "key, lastOpenedAt",
		tracks: "key, videoKey",
	});
	// Этап 6: переводы дорожек (F4).
	db.version(2).stores({ translations: "key, trackKey" });
	// Этап 8: токены и цена каждого запроса к LLM (F4).
	db.version(3).stores({ usage: "++id, videoKey, at" });
	// Этап 13: офлайн-словарь EN→RU (F5) и версия загруженного словаря.
	db.version(4).stores({ dictionary: "lemma", forms: "form", meta: "key" });
	// Этап 15: значение в сцене и объяснение реплики от LLM (F5 слой 2, F13).
	db.version(5).stores({ lookups: "key, createdAt", explanations: "key" });
	// Этап 17: коллекция слов (F6).
	db.version(6).stores({ words: "id, videoKey, createdAt" });
	// Этап 18: дневник «не расслышал» (F7).
	db.version(7).stores({ peeks: "key, videoKey" });
	// Этап 23: клипы фраз (F8).
	db.version(8).stores({ audio: "id" });
	// Этап 24: известные слова из Words (F10).
	db.version(9).stores({ known: "lemma" });
	// Этап М4: очередь отправки в Words.
	db.version(10).stores({ outbox: "++seq, wordId" });
	// Этап Д4: память Practice (F16).
	db.version(11).stores({ practice: "key, updatedAt" });
	// Этап Я1: изучаемый язык слова (`learning`); всё сохранённое раньше — английское. У дневника
	// язык уже есть в `trackKey`. Без индекса: слов немного, фильтр — в памяти.
	db.version(12)
		.stores({})
		.upgrade((tx) =>
			tx
				.table("words")
				.toCollection()
				.modify((word: Partial<WordRow>) => {
					word.learning ??= "en";
				}),
		);
	return db;
}
