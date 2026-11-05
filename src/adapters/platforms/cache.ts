import type { AsrWord } from "../../core/asr";
import type { Cue } from "../../core/cues";
import type {
	MissingTrack,
	SubtitleSource,
	Track,
	VideoStore,
} from "../../core/ports";
import {
	coversVideo,
	type Platform,
	parseTrackId,
	trackKey,
	videoKey,
} from "../../core/video";
import { BRIDGE, type CommonMessage, type TrackMessage } from "./bridge";

/** Разобранная дорожка: фразы и, у автосубтитров, поток слов. */
interface Parsed {
	cues: Cue[];
	words?: AsrWord[];
}

/**
 * Источник субтитров поверх моста MAIN и хранилища (SPEC §5). Общий для платформ:
 * `video` — запись в `videos`, `want` — ответ из кэша, `track` — разбор и запись в `tracks`.
 */
export function createCachedSource<Body>(deps: {
	platform: Platform;
	store: VideoStore;
	/** Разбор скачанной дорожки; `words` — поток слов автосубтитров. */
	parse: (msg: TrackMessage<Body>) => Parsed;
	onMessage: (
		cb: (msg: CommonMessage | TrackMessage<Body> | { type: string }) => void,
	) => void;
	post: (msg: CommonMessage) => void;
	now?: () => number;
}): SubtitleSource {
	const { platform, store, parse, post, now = Date.now } = deps;
	const trackCbs: ((
		track: Track | null,
		videoId: string,
		missing?: MissingTrack,
	) => void)[] = [];
	const resetCbs: (() => void)[] = [];
	// Видео, для которого ждём дорожку: ответ кэша по старому видео после смены не нужен.
	let current: string | null = null;

	const deliver = (
		videoId: string,
		trackId: string,
		{ cues, words }: Parsed,
	) => {
		const vKey = videoKey(platform, videoId);
		const track = cues.length
			? {
					videoKey: vKey,
					trackKey: trackKey(vKey, trackId),
					cues,
					...(words && { words }),
				}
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
		let hit: Parsed | null = null;
		try {
			const record = await store.getTrack(key);
			// Чужая дорожка в кэше (субтитры трейлера, п. 49) — промах: MAIN скачает и перезапишет.
			const end = record?.cues.at(-1)?.endMs ?? 0;
			hit = record && coversVideo(end, durationMs) ? record : null;
			if (import.meta.env.DEV && record && !hit)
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
			hit: !!hit?.cues.length,
		});
		if (hit?.cues.length) {
			if (import.meta.env.DEV)
				console.info(`[Words EX] субтитры из кэша: ${key}`);
			deliver(videoId, trackId, {
				cues: hit.cues,
				...(hit.words && { words: hit.words }),
			});
		}
	};

	const save = (msg: TrackMessage<Body>, { cues, words }: Parsed) => {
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
				...(words && { words }),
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
			for (const cb of trackCbs) cb(null, msg.videoId, msg.reason ?? "none");
		else if (msg.type === "track") {
			const parsed = parse(msg);
			save(msg, parsed);
			deliver(msg.videoId, msg.trackId, parsed);
		}
	});

	return {
		onTrack: (cb) => void trackCbs.push(cb),
		onReset: (cb) => void resetCbs.push(cb),
		setActive: (on) => post({ source: BRIDGE, type: "power", on }),
	};
}
