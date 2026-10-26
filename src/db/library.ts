import { type TrackRecord, type VideoMeta, videoKey } from "../core/video";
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
		await db.videos.put(row);
		return row;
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
