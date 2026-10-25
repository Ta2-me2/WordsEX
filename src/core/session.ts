import type { Cue } from "./cues";
import { listenKeys } from "./keys";
import {
	type Effect,
	IDLE,
	type NavState,
	onExternal,
	onFrame,
	onKey,
} from "./navigation";
import type { PlayerControl, SubtitleSource } from "./ports";

export interface OverlayControl {
	show(cue: Cue): void;
	hide(): void;
}

/** Цикл С1: источник субтитров, плеер и оверлей связываются навигацией. Сайта ядро не знает. */
export function startSession(deps: {
	player: PlayerControl;
	source: SubtitleSource;
	overlay: OverlayControl;
	label: string;
}) {
	const { player, source, overlay, label } = deps;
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

	// Источник подключаем после плеера: он сразу просит MAIN прислать дорожку.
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
				: `[Words EX] нет подходящих субтитров для ${videoId} (${label})`,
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
}
