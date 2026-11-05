import type { PlayerControl } from "../../../core/ports";
import { onVideoFrame } from "../frames";
import { isAdShowing } from "./ads";

const OWN_SEEK_TOLERANCE_MS = 50;

// На YouTube `video.currentTime` безопасен; M7375 — ограничение Netflix (CLAUDE.md).
export function createYoutubePlayer(
	video: HTMLVideoElement,
	container: HTMLElement,
): PlayerControl {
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

	const adCbs: ((ad: boolean) => void)[] = [];
	let lastAd = isAdShowing(container);
	let observer: MutationObserver | null = null;

	return {
		currentMs: () => video.currentTime * 1000,
		paused: () => video.paused,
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
		onFrame: (cb) => onVideoFrame(video, cb),
		onExternal: (cb) => void externalCbs.push(cb),
		onAd(cb) {
			adCbs.push(cb);
			observer ??= (() => {
				const o = new MutationObserver(() => {
					const now = isAdShowing(container);
					if (now === lastAd) return;
					lastAd = now;
					for (const f of adCbs) f(now);
				});
				o.observe(container, { attributes: true, attributeFilter: ["class"] });
				return o;
			})();
			cb(lastAd);
		},
	};
}
