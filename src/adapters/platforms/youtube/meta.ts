import type { VideoMeta } from "../../../core/video";

/** `videoDetails` из `getPlayerResponse()`: только то, что нам нужно. */
export interface VideoDetails {
	videoId?: string;
	title?: string;
	author?: string;
	lengthSeconds?: string | number;
}

/** Метаданные видео YouTube (SPEC §5): канал и название; без `videoId` — `null`. */
export function youtubeMeta(
	details: VideoDetails | undefined,
): VideoMeta | null {
	if (!details?.videoId) return null;
	const seconds = Number(details.lengthSeconds);
	const meta: VideoMeta = {
		platform: "youtube",
		videoId: details.videoId,
		title: details.title?.trim() ?? "",
		durationMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0,
	};
	const channel = details.author?.trim();
	if (channel) meta.channel = channel;
	return meta;
}
