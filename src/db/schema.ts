import Dexie, { type EntityTable } from "dexie";
import type { TrackRecord, VideoMeta } from "../core/video";

export interface VideoRow extends VideoMeta {
	/** `platform:videoId` */
	key: string;
	lastOpenedAt: number;
}

export type WordsDb = Dexie & {
	videos: EntityTable<VideoRow, "key">;
	tracks: EntityTable<TrackRecord, "key">;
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
	return db;
}
