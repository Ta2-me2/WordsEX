import { browser } from "#imports";
import type { DictEntry } from "../core/dictionary";
import type { TranslationStore, VideoStore, WordLookup } from "../core/ports";
import type { ExplanationRow, LookupRow, SceneStore } from "../core/scene";
import type {
	BatchMark,
	CueTranslation,
	Prep,
	TranslationHead,
	TranslationRecord,
} from "../core/translation";
import type { UsageTotal } from "../core/usage";
import type { TrackRecord, VideoMeta } from "../core/video";
import type { VideoRow } from "./schema";

// Контент-скрипт → фон: БД живёт в фоне, в origin расширения (DECISIONS п. 42).
// Клиент без Dexie: в контент-скрипт на чужой странице она не попадает.
export type DbRequest =
	| { channel: "words-ex:db"; op: "openVideo"; meta: VideoMeta }
	| { channel: "words-ex:db"; op: "getVideo"; key: string }
	| { channel: "words-ex:db"; op: "getTrack"; key: string }
	| { channel: "words-ex:db"; op: "putTrack"; track: TrackRecord }
	| { channel: "words-ex:db"; op: "getTranslation"; key: string }
	| {
			channel: "words-ex:db";
			op: "putTranslated";
			head: TranslationHead;
			byCue: Record<string, CueTranslation>;
			batch: BatchMark;
	  }
	| {
			channel: "words-ex:db";
			op: "putPrepared";
			head: TranslationHead;
			prep: Prep;
	  }
	| { channel: "words-ex:db"; op: "usageOf"; videoKey: string }
	| { channel: "words-ex:db"; op: "lookupWords"; words: string[] }
	| { channel: "words-ex:db"; op: "getLookup"; key: string }
	| { channel: "words-ex:db"; op: "putLookup"; row: LookupRow }
	| { channel: "words-ex:db"; op: "getExplanation"; key: string }
	| { channel: "words-ex:db"; op: "putExplanation"; row: ExplanationRow };

export type DbResponse =
	| { ok: true; value: unknown }
	| { ok: false; error: string };

export const CHANNEL = "words-ex:db";

async function call(req: DbRequest): Promise<unknown> {
	const res = (await browser.runtime.sendMessage(req)) as
		| DbResponse
		| undefined;
	if (!res) throw new Error("фон не ответил");
	if (!res.ok) throw new Error(res.error);
	return res.value;
}

/** Что панель читает из БД: видео и его токены (F12 «Серия»). */
export interface LibraryReader {
	getVideo(key: string): Promise<VideoRow | null>;
	usageOf(videoKey: string): Promise<UsageTotal>;
}

/** В контент-скрипте и панели: хранилище через сообщения фону. */
export function createDbClient(): VideoStore &
	TranslationStore &
	LibraryReader &
	WordLookup &
	SceneStore {
	return {
		getLookup: async (key) =>
			(await call({
				channel: CHANNEL,
				op: "getLookup",
				key,
			})) as LookupRow | null,
		putLookup: async (row) => {
			await call({ channel: CHANNEL, op: "putLookup", row });
		},
		getExplanation: async (key) =>
			(await call({
				channel: CHANNEL,
				op: "getExplanation",
				key,
			})) as ExplanationRow | null,
		putExplanation: async (row) => {
			await call({ channel: CHANNEL, op: "putExplanation", row });
		},
		lookupWords: async (words) =>
			(await call({ channel: CHANNEL, op: "lookupWords", words })) as Record<
				string,
				DictEntry[]
			>,
		getVideo: async (key) =>
			(await call({
				channel: CHANNEL,
				op: "getVideo",
				key,
			})) as VideoRow | null,
		usageOf: async (videoKey) =>
			(await call({ channel: CHANNEL, op: "usageOf", videoKey })) as UsageTotal,
		openVideo: async (meta) => {
			await call({ channel: CHANNEL, op: "openVideo", meta });
		},
		getTrack: async (key) =>
			(await call({
				channel: CHANNEL,
				op: "getTrack",
				key,
			})) as TrackRecord | null,
		putTrack: async (track) => {
			await call({ channel: CHANNEL, op: "putTrack", track });
		},
		getTranslation: async (key) =>
			(await call({
				channel: CHANNEL,
				op: "getTranslation",
				key,
			})) as TranslationRecord | null,
		putTranslated: async (head, byCue, batch) => {
			await call({ channel: CHANNEL, op: "putTranslated", head, byCue, batch });
		},
		putPrepared: async (head, prep) => {
			await call({ channel: CHANNEL, op: "putPrepared", head, prep });
		},
	};
}
