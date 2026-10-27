import { describe, expect, it } from "vitest";
import {
	HOVER_IDLE,
	hoverEnter,
	hoverExternal,
	hoverLeave,
} from "../../src/core/hover-pause";

const playing = { always: true, playing: true, enabled: true };

describe("пауза при наведении (С2 п. 2)", () => {
	it("«всегда», видео играет: наведение — пауза, уход — играть дальше", () => {
		const enter = hoverEnter(HOVER_IDLE, playing);
		expect(enter.effects).toEqual([{ type: "pause" }]);
		const leave = hoverLeave(enter.state, { paused: true });
		expect(leave.effects).toEqual([{ type: "play" }]);
		expect(leave.state).toEqual(HOVER_IDLE);
	});

	it("пауза вручную: наведение и уход видео не трогают", () => {
		const enter = hoverEnter(HOVER_IDLE, { ...playing, playing: false });
		expect(enter.effects).toEqual([]);
		expect(hoverLeave(enter.state, { paused: true }).effects).toEqual([]);
	});

	it("«на слух»: наведение только открывает попап", () => {
		const enter = hoverEnter(HOVER_IDLE, { ...playing, always: false });
		expect(enter.effects).toEqual([]);
		expect(hoverLeave(enter.state, { paused: true }).effects).toEqual([]);
	});

	it("настройка выключена — ничего", () => {
		expect(
			hoverEnter(HOVER_IDLE, { ...playing, enabled: false }).effects,
		).toEqual([]);
	});

	it("после нашей паузы видео тронули (правый Shift, play сайта) — уход не запускает", () => {
		const { state } = hoverEnter(HOVER_IDLE, playing);
		expect(hoverLeave(hoverExternal(), { paused: true }).effects).toEqual([]);
		expect(state.ours).toBe(true);
	});

	it("видео уже играет к уходу мыши — второй play не нужен", () => {
		const { state } = hoverEnter(HOVER_IDLE, playing);
		expect(hoverLeave(state, { paused: false }).effects).toEqual([]);
	});

	it("повторное наведение, пока пауза наша, — вторая пауза не ставится", () => {
		const { state } = hoverEnter(HOVER_IDLE, playing);
		expect(hoverEnter(state, playing).effects).toEqual([]);
	});
});
