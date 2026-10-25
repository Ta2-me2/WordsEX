import { type Cue, cueAt, findCueAt, lastEndedBefore } from "./cues";

// Порог правила ← (С1): текущая фраза, если она началась не меньше 0,7 с назад.
export const BACK_THRESHOLD_MS = 700;

export type NavKey = "ArrowLeft" | "ArrowRight" | "ArrowDown" | "Space";

export type NavState =
	| { kind: "idle" }
	| { kind: "peek"; index: number; awaitingPause: boolean; arrived: boolean };

export type Effect =
	| { type: "seek"; ms: number }
	| { type: "play" }
	| { type: "pause" }
	| { type: "show"; cue: Cue }
	| { type: "hide" }
	| { type: "swallow" }
	| { type: "passThrough" };

export interface Step {
	state: NavState;
	effects: Effect[];
}

export const IDLE: NavState = { kind: "idle" };

function showFrom(index: number, cues: readonly Cue[]): Step {
	const cue = cueAt(cues, index);
	return {
		state: { kind: "peek", index, awaitingPause: true, arrived: false },
		effects: [
			{ type: "seek", ms: cue.startMs },
			{ type: "show", cue },
			{ type: "play" },
		],
	};
}

// Какую фразу выбирает ← вне подсмотра (С1).
function backTarget(cues: readonly Cue[], nowMs: number): number {
	const current = findCueAt(cues, nowMs);
	if (current >= 0) {
		if (nowMs - cueAt(cues, current).startMs >= BACK_THRESHOLD_MS)
			return current;
		return current > 0 ? current - 1 : 0;
	}
	return lastEndedBefore(cues, nowMs);
}

function back(state: NavState, cues: readonly Cue[], nowMs: number): Step {
	const target =
		state.kind === "peek"
			? Math.max(0, state.index - 1)
			: backTarget(cues, nowMs);
	if (target < 0) return { state, effects: [{ type: "swallow" }] };
	return showFrom(target, cues);
}

export function onKey(
	state: NavState,
	key: NavKey,
	nowMs: number,
	cues: readonly Cue[],
): Step {
	if (cues.length === 0) return { state, effects: [{ type: "passThrough" }] };
	switch (key) {
		case "ArrowLeft":
			return back(state, cues, nowMs);
		case "ArrowRight": {
			const base =
				state.kind === "peek"
					? state.index
					: Math.max(findCueAt(cues, nowMs), lastEndedBefore(cues, nowMs));
			const next = base + 1;
			if (next >= cues.length) return { state, effects: [{ type: "swallow" }] };
			return showFrom(next, cues);
		}
		case "ArrowDown":
			return state.kind === "peek"
				? showFrom(state.index, cues)
				: back(state, cues, nowMs);
		case "Space":
			if (state.kind === "idle")
				return { state, effects: [{ type: "passThrough" }] };
			return { state: IDLE, effects: [{ type: "hide" }, { type: "play" }] };
	}
}

// Запас вокруг фразы, в который должен попасть кадр после перемотки.
const ARRIVE_SLACK_MS = 250;

// Кадр плеера: в конце показанной фразы ставим паузу, фраза остаётся видна.
// Пока кадры не дошли до фразы, это ещё старая позиция до перемотки: паузу не ставим.
export function onFrame(
	state: NavState,
	mediaMs: number,
	cues: readonly Cue[],
): Step {
	if (state.kind !== "peek" || !state.awaitingPause)
		return { state, effects: [] };
	const cue = cueAt(cues, state.index);
	let current = state;
	if (!state.arrived) {
		if (
			mediaMs < cue.startMs - ARRIVE_SLACK_MS ||
			mediaMs >= cue.endMs + ARRIVE_SLACK_MS
		)
			return { state, effects: [] };
		current = { ...state, arrived: true };
	}
	if (mediaMs < cue.endMs) return { state: current, effects: [] };
	return {
		state: { ...current, awaitingPause: false },
		effects: [{ type: "pause" }],
	};
}

// play или перемотка не от расширения отменяют подсмотр вместе с отложенной паузой.
export function onExternal(state: NavState): Step {
	if (state.kind === "idle") return { state, effects: [] };
	return { state: IDLE, effects: [{ type: "hide" }] };
}
