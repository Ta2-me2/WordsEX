import type { PlayerControl } from "../core/ports";

/**
 * Мышь над плашкой — видео на паузе, ушла — играет. Снимаем только свою паузу; `resume: false` —
 * забыть её, не запуская видео.
 */
export function holdPlayer(player: PlayerControl) {
	let held = false;
	return (on: boolean, resume = true) => {
		if (on && !player.paused()) {
			player.pause();
			held = true;
		} else if (!on && held) {
			held = false;
			if (resume) player.play();
		}
	};
}
