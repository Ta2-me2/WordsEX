import type { PlayerControl } from "../../../core/ports";
import { createHtml5Player } from "../html5-player";
import { isAdShowing } from "./ads";

// На YouTube `video.currentTime` безопасен; M7375 — ограничение Netflix (CLAUDE.md).
// Управление — общий HTML5-плеер (этап Л3); YouTube добавляет только свою рекламу.
export function createYoutubePlayer(
	video: HTMLVideoElement,
	container: HTMLElement,
): PlayerControl {
	return createHtml5Player(video, {
		current: () => isAdShowing(container),
		watch: (onChange) =>
			new MutationObserver(onChange).observe(container, {
				attributes: true,
				attributeFilter: ["class"],
			}),
	});
}
