import Dexie, { type EntityTable } from "dexie";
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
};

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
	return db;
}
