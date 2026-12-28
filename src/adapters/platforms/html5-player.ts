import type { PlayerControl } from "../../core/ports";
import { onVideoFrame } from "./frames";

const OWN_SEEK_TOLERANCE_MS = 50;

/** Реклама сайта: платформа сама знает, как её узнать и когда она меняется. */
export interface AdSource {
	current(): boolean;
	/** Звать `onChange` при возможной смене: проверять `current()` заново. */
	watch(onChange: () => void): void;
}

export interface Html5PlayerControl extends PlayerControl {
	/** Другое `<video>` на странице (смена серии, смена видео в плеере): события и кадры — с него. */
	setVideo(video: HTMLVideoElement): void;
}

/**
 * Управление обычным HTML5-плеером (YouTube и «любые сайты»): `currentTime`, `play()`, `pause()`.
 * На YouTube `video.currentTime` безопасен; M7375 — ограничение Netflix (CLAUDE.md).
 * `onAd` есть, только если платформа дала `ads`.
 */
export function createHtml5Player(
	initial: HTMLVideoElement,
	ads?: AdSource,
): Html5PlayerControl {
	let video = initial;
	// Свою перемотку узнаём по целевому времени: события `seeking` приходят позже присваивания
	// и могут быть от чужой перемотки, сделанной за миг до нашей.
	let ownSeekMs: number | null = null;
	let ownPlays = 0;
	const externalCbs: (() => void)[] = [];
	const frameCbs: ((mediaMs: number) => void)[] = [];
	const notify = () => {
		for (const cb of externalCbs) cb();
	};

	const bind = (next: HTMLVideoElement) => {
		video = next;
		ownSeekMs = null;
		ownPlays = 0;
		next.addEventListener("seeking", () => {
			if (next !== video) return;
			const atTarget =
				ownSeekMs !== null &&
				Math.abs(next.currentTime * 1000 - ownSeekMs) < OWN_SEEK_TOLERANCE_MS;
			if (!atTarget) notify();
		});
		next.addEventListener("seeked", () => {
			// `seeked` прошлой перемотки бывает уже в очереди, когда начинается наша: тогда `seeking`
			// ещё `true`, и сбросить цель — принять свой же следующий `seeking` за чужой.
			if (next === video && !next.seeking) ownSeekMs = null;
		});
		next.addEventListener("play", () => {
			if (next !== video) return;
			if (ownPlays > 0) ownPlays--;
			else notify();
		});
		// Кадры старого `<video>` после смены в навигацию не идут.
		onVideoFrame(next, (mediaMs) => {
			if (next !== video) return;
			for (const cb of frameCbs) cb(mediaMs);
		});
	};
	bind(initial);

	const player: Html5PlayerControl = {
		currentMs: () => video.currentTime * 1000,
		paused: () => video.paused,
		durationMs: () => video.duration * 1000,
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
		rate: () => video.playbackRate,
		setRate(rate) {
			video.preservesPitch = true;
			video.playbackRate = rate;
		},
		onFrame: (cb) => void frameCbs.push(cb),
		onExternal: (cb) => void externalCbs.push(cb),
		setVideo(next) {
			if (next !== video) bind(next);
		},
	};

	if (ads) {
		const adCbs: ((ad: boolean) => void)[] = [];
		let lastAd = ads.current();
		let watching = false;
		player.onAd = (cb) => {
			adCbs.push(cb);
			if (!watching) {
				watching = true;
				ads.watch(() => {
					const now = ads.current();
					if (now === lastAd) return;
					lastAd = now;
					for (const f of adCbs) f(now);
				});
			}
			cb(lastAd);
		};
	}
	return player;
}
