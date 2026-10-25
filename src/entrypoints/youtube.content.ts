import { defineContentScript } from "#imports";
import { createYoutubePlayer } from "../adapters/platforms/youtube/player";
import { createYoutubeSource } from "../adapters/platforms/youtube/source";
import type { Cue } from "../core/cues";
import { listenKeys } from "../core/keys";
import {
	type Effect,
	IDLE,
	type NavState,
	onExternal,
	onFrame,
	onKey,
} from "../core/navigation";
import { mountOverlay } from "../core/overlay/mount";
import type { PlayerControl } from "../core/ports";

const POLL_MS = 250;

// Ждём элементы плеера: на SPA-странице они появляются не сразу.
function whenPlayer(): Promise<{
	video: HTMLVideoElement;
	container: HTMLElement;
}> {
	return new Promise((resolve) => {
		const timer = setInterval(() => {
			const container = document.getElementById("movie_player");
			const video = container?.querySelector("video");
			if (container && video) {
				clearInterval(timer);
				resolve({ video, container });
			}
		}, POLL_MS);
	});
}

export default defineContentScript({
	matches: ["*://*.youtube.com/*"],
	async main() {
		console.info("[Words EX] youtube.content");
		const { video, container } = await whenPlayer();
		const player: PlayerControl = createYoutubePlayer(video);
		const overlay = mountOverlay(container);

		let cues: Cue[] = [];
		let state: NavState = IDLE;

		const apply = (effects: Effect[]): boolean => {
			let ours = false;
			for (const effect of effects) {
				if (effect.type === "passThrough") return false;
				ours = true;
				if (effect.type === "seek") player.seek(effect.ms);
				else if (effect.type === "play") player.play();
				else if (effect.type === "pause") player.pause();
				else if (effect.type === "show") overlay.show(effect.cue);
				else if (effect.type === "hide") overlay.hide();
			}
			return ours;
		};
		const run = (step: { state: NavState; effects: Effect[] }) => {
			state = step.state;
			return apply(step.effects);
		};

		// Источник создаём после плеера: он сразу просит MAIN прислать дорожку, а слушатели ставятся в этом же такте.
		const source = createYoutubeSource();
		source.onReset(() => {
			cues = [];
			state = IDLE;
			overlay.hide();
		});
		source.onTrack((found, videoId) => {
			cues = found ?? [];
			console.info(
				found
					? `[Words EX] ${found.length} фраз для ${videoId}`
					: `[Words EX] нет субтитров от людей для ${videoId}`,
			);
		});

		listenKeys((key) => run(onKey(state, key, player.currentMs(), cues)));
		player.onExternal(() => run(onExternal(state)));
		player.onFrame((mediaMs) => {
			const step = onFrame(state, mediaMs, cues);
			const pausing = step.effects.some((e) => e.type === "pause");
			const cue = state.kind === "peek" ? cues[state.index] : undefined;
			run(step);
			// Задержка паузы: на какой кадр после endMs мы попали (критерий ≤ 100 мс).
			if (import.meta.env.DEV && pausing && cue)
				console.info(
					`[Words EX] пауза +${Math.round(mediaMs - cue.endMs)} мс после конца фразы`,
				);
		});
	},
});
