// Пауза при наведении на субтитры (С2 п. 2, F3): только в «всегда» и только если видео играло.
// Уход мыши снимает только паузу, которую поставило само наведение.

/** `ours` — видео стоит, потому что на субтитры навели мышь, и с тех пор его никто не трогал. */
export interface HoverState {
	ours: boolean;
}

export type HoverEffect = { type: "pause" } | { type: "play" };

export interface HoverStep {
	state: HoverState;
	effects: HoverEffect[];
}

export const HOVER_IDLE: HoverState = { ours: false };

/** Мышь пришла на субтитры. `always` — режим «всегда», `enabled` — настройка. */
export function hoverEnter(
	state: HoverState,
	at: { always: boolean; playing: boolean; enabled: boolean },
): HoverStep {
	if (state.ours || !at.always || !at.playing || !at.enabled)
		return { state, effects: [] };
	return { state: { ours: true }, effects: [{ type: "pause" }] };
}

/** Мышь ушла с субтитров и попапа: играть дальше, только если паузу поставили мы и видео стоит. */
export function hoverLeave(
	state: HoverState,
	at: { paused: boolean },
): HoverStep {
	return {
		state: HOVER_IDLE,
		effects: state.ours && at.paused ? [{ type: "play" }] : [],
	};
}

/**
 * Видео тронули не наведением: play или перемотка сайта, правый Shift, Пробел, смена режима.
 * Пауза больше не наша — уход мыши ничего не запустит.
 */
export const hoverExternal = (): HoverState => HOVER_IDLE;
