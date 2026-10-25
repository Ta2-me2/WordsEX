import type { PlayerControl } from "../../../core/ports";

const FRAME_FALLBACK_MS = 16;
const OWN_SEEK_TOLERANCE_MS = 50;

// На YouTube `video.currentTime` безопасен; M7375 — ограничение Netflix (CLAUDE.md).
export function createYoutubePlayer(video: HTMLVideoElement): PlayerControl {
	// Свою перемотку узнаём по целевому времени: события `seeking` приходят позже присваивания
	// и могут быть от чужой перемотки, сделанной за миг до нашей.
	let ownSeekMs: number | null = null;
	let ownPlays = 0;
	const externalCbs: (() => void)[] = [];
	const notify = () => {
		for (const cb of externalCbs) cb();
	};

	video.addEventListener("seeking", () => {
		const atTarget =
			ownSeekMs !== null &&
			Math.abs(video.currentTime * 1000 - ownSeekMs) < OWN_SEEK_TOLERANCE_MS;
		if (!atTarget) notify();
	});
	video.addEventListener("seeked", () => {
		ownSeekMs = null;
	});
	video.addEventListener("play", () => {
		if (ownPlays > 0) ownPlays--;
		else notify();
	});

	return {
		currentMs: () => video.currentTime * 1000,
		seek(ms) {
			ownSeekMs = ms;
			video.currentTime = ms / 1000;
		},
		play() {
			if (video.paused) ownPlays++;
			void video.play().catch(() => {
				ownPlays = Math.max(0, ownPlays - 1);
			});
		},
		pause: () => video.pause(),
		onFrame(cb) {
			const tick = (_now?: number, meta?: { mediaTime: number }) => {
				cb(meta ? meta.mediaTime * 1000 : video.currentTime * 1000);
				schedule();
			};
			const schedule = () => {
				if ("requestVideoFrameCallback" in video)
					video.requestVideoFrameCallback(tick);
				else setTimeout(tick, FRAME_FALLBACK_MS);
			};
			schedule();
		},
		onExternal: (cb) => void externalCbs.push(cb),
	};
}
