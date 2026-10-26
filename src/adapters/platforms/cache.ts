import type { Cue } from "../../core/cues";
import type { SubtitleSource, Track, VideoStore } from "../../core/ports";
import {
	coversVideo,
	type Platform,
	parseTrackId,
	trackKey,
	videoKey,
} from "../../core/video";
import { BRIDGE, type CommonMessage, type TrackMessage } from "./bridge";

/**
 * Источник субтитров поверх моста MAIN и хранилища (SPEC §5). Общий для платформ:
 * `video` — запись в `videos`, `want` — ответ из кэша, `track` — разбор и запись в `tracks`.
 */
export function createCachedSource<Body>(deps: {
	platform: Platform;
	store: VideoStore;
	parse: (msg: TrackMessage<Body>) => Cue[];
	onMessage: (
		cb: (msg: CommonMessage | TrackMessage<Body> | { type: string }) => void,
	) => void;
	post: (msg: CommonMessage) => void;
	now?: () => number;
}): SubtitleSource {
	const { platform, store, parse, post, now = Date.now } = deps;
	const trackCbs: ((track: Track | null, videoId: string) => void)[] = [];
	const resetCbs: (() => void)[] = [];
	// Видео, для которого ждём дорожку: ответ кэша по старому видео после смены не нужен.
	let current: string | null = null;

	const deliver = (videoId: string, trackId: string, cues: Cue[]) => {
		const vKey = videoKey(platform, videoId);
		const track = cues.length
			? { videoKey: vKey, trackKey: trackKey(vKey, trackId), cues }
			: null;
		for (const cb of trackCbs) cb(track, videoId);
	};

	const lookup = async (
		videoId: string,
		trackId: string,
		durationMs: number,
	) => {
		current = videoId;
		const key = trackKey(videoKey(platform, videoId), trackId);
		let hit: Cue[] | null = null;
		try {
			const cues = (await store.getTrack(key))?.cues ?? null;
			// Чужая дорожка в кэше (субтитры трейлера, п. 49) — промах: MAIN скачает и перезапишет.
			const end = cues?.at(-1)?.endMs ?? 0;
			hit = cues && coversVideo(end, durationMs) ? cues : null;
			if (import.meta.env.DEV && cues && !hit)
				console.info(
					`[Words EX] кэш не покрывает видео, качаем заново: ${key}`,
				);
		} catch (error) {
			// Хранилище сломалось — промах: MAIN скачает дорожку сам.
			console.warn("[Words EX] кэш субтитров недоступен", error);
		}
		if (current !== videoId) return;
		post({
			source: BRIDGE,
			type: "have",
			videoId,
			trackId,
			hit: !!hit?.length,
		});
		if (hit?.length) {
			if (import.meta.env.DEV)
				console.info(`[Words EX] субтитры из кэша: ${key}`);
			deliver(videoId, trackId, hit);
		}
	};

	const save = (msg: TrackMessage<Body>, cues: Cue[]) => {
		const parsed = parseTrackId(msg.trackId);
		if (!parsed || !cues.length) return;
		const vKey = videoKey(platform, msg.videoId);
		store
			.putTrack({
				key: trackKey(vKey, msg.trackId),
				videoKey: vKey,
				trackId: msg.trackId,
				...parsed,
				cues,
				fetchedAt: now(),
			})
			.catch((error: unknown) =>
				console.warn("[Words EX] дорожка не сохранилась", error),
			);
	};

	deps.onMessage((raw) => {
		const msg = raw as CommonMessage | TrackMessage<Body>;
		if (msg.type === "reset") {
			current = null;
			for (const cb of resetCbs) cb();
		} else if (msg.type === "video")
			store
				.openVideo(msg.meta)
				.catch((error: unknown) =>
					console.warn("[Words EX] видео не записалось", error),
				);
		else if (msg.type === "want")
			void lookup(msg.videoId, msg.trackId, msg.durationMs ?? 0);
		else if (msg.type === "no-track")
			for (const cb of trackCbs) cb(null, msg.videoId);
		else if (msg.type === "track") {
			const cues = parse(msg);
			save(msg, cues);
			deliver(msg.videoId, msg.trackId, cues);
		}
	});

	return {
		onTrack: (cb) => void trackCbs.push(cb),
		onReset: (cb) => void resetCbs.push(cb),
		setActive: (on) => post({ source: BRIDGE, type: "power", on }),
	};
}
