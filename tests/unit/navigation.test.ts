import { describe, expect, it } from "vitest";
import type { Cue } from "../../src/core/cues";
import {
	BACK_THRESHOLD_MS,
	IDLE,
	type NavKey,
	type NavState,
	OFF,
	onCues,
	onExternal,
	onFrame,
	onKey,
	onMode,
	onPower,
	onReplay,
	onReset,
} from "../../src/core/navigation";

const cue = (i: number, startMs: number, endMs: number): Cue => ({
	id: String(i),
	startMs,
	endMs,
	text: `c${i}`,
});
const cues = [cue(0, 1000, 3000), cue(1, 5000, 7000), cue(2, 8000, 9000)];
const peek = (
	index: number,
	awaitingPause = true,
	arrived = !awaitingPause,
): NavState => ({
	kind: "peek",
	index,
	awaitingPause,
	arrived,
});

const follow = (shown: number, pending: number | null = null): NavState => ({
	kind: "follow",
	shown,
	pending,
});

// Фраза, на которую ушла перемотка (или null).
function target(step: ReturnType<typeof onKey>): number | null {
	const seek = step.effects.find((e) => e.type === "seek");
	if (seek?.type !== "seek") return null;
	return cues.findIndex((c) => c.startMs === seek.ms);
}

describe("← вне подсмотра", () => {
	it.each([
		["внутри фразы ровно 0,7 с", 1000 + BACK_THRESHOLD_MS, 0],
		["внутри фразы глубоко", 2900, 0],
		["внутри второй фразы < 0,7 с → предыдущая", 5300, 0],
		["между фразами → последняя закончившаяся", 4000, 0],
		["после всех фраз", 20000, 2],
		["внутри первой фразы < 0,7 с → она же", 1300, 0],
	])("%s", (_name, nowMs, expected) => {
		const step = onKey(IDLE, "ArrowLeft", nowMs, cues);
		expect(target(step)).toBe(expected);
		expect(step.state).toEqual(peek(expected, true, false));
		expect(step.effects.map((e) => e.type)).toEqual(["seek", "show", "play"]);
	});

	it("до первой фразы: гасим клавишу, ничего не делаем", () => {
		const step = onKey(IDLE, "ArrowLeft", 500, cues);
		expect(step.state).toEqual(IDLE);
		expect(step.effects).toEqual([{ type: "swallow" }]);
	});
});

describe("в подсмотре", () => {
	it("← → фраза раньше", () => {
		expect(target(onKey(peek(2, false), "ArrowLeft", 9000, cues))).toBe(1);
	});

	it("← на первой фразе остаётся на первой", () => {
		expect(target(onKey(peek(0, false), "ArrowLeft", 3000, cues))).toBe(0);
	});

	it("↓ повторяет показанную", () => {
		const step = onKey(peek(1, false), "ArrowDown", 7000, cues);
		expect(target(step)).toBe(1);
		expect(step.state).toEqual(peek(1, true, false));
	});

	it("→ следующая", () => {
		expect(target(onKey(peek(0, false), "ArrowRight", 3000, cues))).toBe(1);
	});

	it("→ на последней гасится", () => {
		const step = onKey(peek(2, false), "ArrowRight", 9000, cues);
		expect(step.state).toEqual(peek(2, false));
		expect(step.effects).toEqual([{ type: "swallow" }]);
	});

	it("Пробел скрывает фразу и играет", () => {
		const step = onKey(peek(1, false), "Space", 7000, cues);
		expect(step.state).toEqual(IDLE);
		expect(step.effects).toEqual([{ type: "hide" }, { type: "play" }]);
	});
});

describe("вне подсмотра", () => {
	it("↓ без показанной работает как ←", () => {
		expect(target(onKey(IDLE, "ArrowDown", 2900, cues))).toBe(0);
	});

	it("→ внутри фразы → следующая", () => {
		expect(target(onKey(IDLE, "ArrowRight", 2000, cues))).toBe(1);
	});

	it("→ между фразами → ближайшая впереди", () => {
		expect(target(onKey(IDLE, "ArrowRight", 4000, cues))).toBe(1);
	});

	it("→ до первой фразы → первая", () => {
		expect(target(onKey(IDLE, "ArrowRight", 0, cues))).toBe(0);
	});

	it("Пробел уходит сайту", () => {
		expect(onKey(IDLE, "Space", 2000, cues).effects).toEqual([
			{ type: "passThrough" },
		]);
	});

	it("без субтитров все клавиши уходят сайту", () => {
		expect(onKey(IDLE, "ArrowLeft", 2000, []).effects).toEqual([
			{ type: "passThrough" },
		]);
	});
});

describe("onFrame", () => {
	it("старый кадр за концом фразы до прихода перемотки паузу не ставит", () => {
		const step = onFrame(peek(0), 9000, cues);
		expect(step.effects).toEqual([]);
		expect(step.state).toEqual(peek(0, true, false));
	});

	it("кадр у начала фразы отмечает приход перемотки", () => {
		expect(onFrame(peek(0), 1000, cues).state).toEqual(peek(0, true, true));
	});

	it("до конца фразы ничего не делает", () => {
		expect(onFrame(peek(0, true, true), 2999, cues).effects).toEqual([]);
	});

	it("в конце фразы ставит паузу один раз, фраза остаётся видна", () => {
		const step = onFrame(peek(0, true, true), 3000, cues);
		expect(step.effects).toEqual([{ type: "pause" }]);
		expect(step.state).toEqual(peek(0, false, true));
		expect(onFrame(step.state, 3040, cues).effects).toEqual([]);
	});

	it("вне подсмотра ничего не делает", () => {
		expect(onFrame(IDLE, 3000, cues).effects).toEqual([]);
	});
});

describe("onExternal", () => {
	it("отменяет подсмотр и отложенную паузу", () => {
		const step = onExternal(peek(1));
		expect(step.state).toEqual(IDLE);
		expect(step.effects).toEqual([{ type: "hide" }]);
		expect(onFrame(step.state, 7000, cues).effects).toEqual([]);
	});

	it("в idle ничего не делает", () => {
		expect(onExternal(IDLE).effects).toEqual([]);
	});
});

// Этап 3: таблица «клавиша × режим × состояние → действие» (F3).
// Действие — новое состояние, типы эффектов и фраза, куда ушла перемотка.
describe("клавиша × режим × состояние", () => {
	type Row = [
		string,
		NavState,
		NavKey,
		number,
		NavState,
		string[],
		number | null,
	];
	const S = "swallow";
	const P = "passThrough";
	const rows: Row[] = [
		// Выключено: всё уходит сайту.
		["выкл", OFF, "ArrowLeft", 2900, OFF, [P], null],
		["выкл", OFF, "ArrowRight", 2900, OFF, [P], null],
		["выкл", OFF, "ArrowDown", 2900, OFF, [P], null],
		["выкл", OFF, "Space", 2900, OFF, [P], null],
		["выкл", OFF, "KeyH", 2900, OFF, [P], null],
		["выкл", OFF, "ArrowUp", 2900, OFF, [P], null],
		// «На слух», ничего не показано.
		["на слух", IDLE, "ArrowLeft", 2900, peek(0), ["seek", "show", "play"], 0],
		["на слух", IDLE, "ArrowRight", 2900, peek(1), ["seek", "show", "play"], 1],
		["на слух", IDLE, "ArrowDown", 2900, peek(0), ["seek", "show", "play"], 0],
		["на слух", IDLE, "Space", 2900, IDLE, [P], null],
		// ↑ без показанной фразы ничего не делает и сайту не уходит.
		["на слух", IDLE, "ArrowUp", 2900, IDLE, [S], null],
		["на слух", IDLE, "KeyH", 2900, follow(0), ["mode", "show"], null],
		[
			"на слух, между фразами",
			IDLE,
			"KeyH",
			4000,
			follow(-1),
			["mode", "hide"],
			null,
		],
		// «На слух», подсмотр ждёт паузы.
		[
			"подсмотр",
			peek(1),
			"ArrowLeft",
			5500,
			peek(0),
			["seek", "show", "play"],
			0,
		],
		[
			"подсмотр",
			peek(1),
			"ArrowRight",
			5500,
			peek(2),
			["seek", "show", "play"],
			2,
		],
		[
			"подсмотр",
			peek(1),
			"ArrowDown",
			5500,
			peek(1),
			["seek", "show", "play"],
			1,
		],
		["подсмотр", peek(1), "Space", 5500, IDLE, ["hide", "play"], null],
		["подсмотр", peek(1), "ArrowUp", 5500, peek(1), ["reveal"], null],
		[
			"пауза подсмотра",
			peek(1, false),
			"ArrowUp",
			7000,
			peek(1, false),
			["reveal"],
			null,
		],
		[
			"подсмотр: H отменяет паузу",
			peek(1),
			"KeyH",
			5500,
			follow(1),
			["mode", "show"],
			null,
		],
		// «На слух», на паузе в конце фразы.
		[
			"пауза подсмотра",
			peek(1, false),
			"ArrowLeft",
			7000,
			peek(0),
			["seek", "show", "play"],
			0,
		],
		[
			"пауза подсмотра",
			peek(1, false),
			"ArrowRight",
			7000,
			peek(2),
			["seek", "show", "play"],
			2,
		],
		[
			"пауза подсмотра",
			peek(1, false),
			"ArrowDown",
			7000,
			peek(1),
			["seek", "show", "play"],
			1,
		],
		[
			"пауза подсмотра",
			peek(1, false),
			"Space",
			7000,
			IDLE,
			["hide", "play"],
			null,
		],
		[
			"пауза подсмотра",
			peek(1, false),
			"KeyH",
			7000,
			follow(-1),
			["mode", "hide"],
			null,
		],
		// «Всегда», между фразами.
		[
			"всегда, нет фразы",
			follow(-1),
			"ArrowLeft",
			4000,
			follow(0, 0),
			["seek", "show"],
			0,
		],
		[
			"всегда, нет фразы",
			follow(-1),
			"ArrowRight",
			4000,
			follow(1, 1),
			["seek", "show"],
			1,
		],
		[
			"всегда, нет фразы",
			follow(-1),
			"ArrowDown",
			4000,
			follow(0, 0),
			["seek", "show"],
			0,
		],
		["всегда, нет фразы", follow(-1), "Space", 4000, follow(-1), [P], null],
		["всегда, нет фразы", follow(-1), "ArrowUp", 4000, follow(-1), [S], null],
		[
			"всегда, нет фразы",
			follow(-1),
			"KeyH",
			4000,
			IDLE,
			["mode", "hide"],
			null,
		],
		// «Всегда», идёт фраза: без паузы и без play.
		[
			"всегда, фраза ≥ 0,7 с: ← на фразу раньше, не в начало текущей",
			follow(1),
			"ArrowLeft",
			6000,
			follow(0, 0),
			["seek", "show"],
			0,
		],
		[
			"всегда, фраза < 0,7 с: тоже фраза раньше",
			follow(1),
			"ArrowLeft",
			5300,
			follow(0, 0),
			["seek", "show"],
			0,
		],
		[
			"всегда, фраза",
			follow(1),
			"ArrowRight",
			6000,
			follow(2, 2),
			["seek", "show"],
			2,
		],
		[
			"всегда, фраза",
			follow(1),
			"ArrowDown",
			6000,
			follow(1, 1),
			["seek", "show"],
			1,
		],
		["всегда, фраза", follow(1), "Space", 6000, follow(1), [P], null],
		["всегда, фраза", follow(1), "ArrowUp", 6000, follow(1), ["reveal"], null],
		[
			"всегда, перемотка не дошла",
			follow(-1, 1),
			"ArrowUp",
			4000,
			follow(-1, 1),
			["reveal"],
			null,
		],
		["всегда, фраза", follow(1), "KeyH", 6000, IDLE, ["mode", "hide"], null],
		// «Всегда», своя перемотка ещё не дошла: время старое, считаем от цели.
		[
			"всегда, перемотка в пути",
			follow(1, 1),
			"ArrowLeft",
			8500,
			follow(0, 0),
			["seek", "show"],
			0,
		],
		[
			"всегда, перемотка в пути",
			follow(1, 1),
			"ArrowRight",
			8500,
			follow(2, 2),
			["seek", "show"],
			2,
		],
		[
			"всегда, перемотка в пути",
			follow(1, 1),
			"ArrowDown",
			8500,
			follow(1, 1),
			["seek", "show"],
			1,
		],
		[
			"всегда, первая фраза",
			follow(0, 0),
			"ArrowLeft",
			3000,
			follow(0, 0),
			["seek", "show"],
			0,
		],
		[
			"всегда, последняя фраза",
			follow(2),
			"ArrowRight",
			8500,
			follow(2),
			[S],
			null,
		],
		[
			"всегда, до первой фразы",
			follow(-1),
			"ArrowLeft",
			500,
			follow(-1),
			[S],
			null,
		],
	];
	it.each(rows)("%s: %s", (_name, from, key, nowMs, state, effects, seekTo) => {
		const step = onKey(from, key, nowMs, cues);
		expect(step.state).toEqual(state);
		expect(step.effects.map((e) => e.type)).toEqual(effects);
		expect(target(step)).toBe(seekTo);
	});

	it("H пишет режим в эффекте", () => {
		expect(onKey(IDLE, "KeyH", 2900, cues).effects[0]).toEqual({
			type: "mode",
			mode: "always",
		});
		expect(onKey(follow(0), "KeyH", 2900, cues).effects[0]).toEqual({
			type: "mode",
			mode: "hear",
		});
	});

	it("без субтитров стрелки уходят сайту, H — наша", () => {
		expect(onKey(follow(-1), "ArrowLeft", 2000, []).effects).toEqual([
			{ type: "passThrough" },
		]);
		expect(onKey(IDLE, "KeyH", 2000, []).state).toEqual(follow(-1));
	});
});

describe("onFrame в «всегда»", () => {
	it("показывает фразу под кадром только при смене", () => {
		const step = onFrame(follow(-1), 1000, cues);
		expect(step.state).toEqual(follow(0));
		expect(step.effects.map((e) => e.type)).toEqual(["show"]);
		expect(onFrame(step.state, 2000, cues).effects).toEqual([]);
		const gap = onFrame(step.state, 3000, cues);
		expect(gap.state).toEqual(follow(-1));
		expect(gap.effects).toEqual([{ type: "hide" }]);
	});

	it("кадр старой позиции до прихода перемотки ничего не меняет", () => {
		const step = onFrame(follow(0, 0), 9500, cues);
		expect(step.state).toEqual(follow(0, 0));
		expect(step.effects).toEqual([]);
	});

	it("пришли чуть раньше начала — фраза остаётся показанной", () => {
		expect(onFrame(follow(1, 1), 4900, cues)).toEqual({
			state: follow(1, 1),
			effects: [],
		});
	});

	it("кадр внутри цели снимает pending, паузы нет", () => {
		const step = onFrame(follow(1, 1), 5010, cues);
		expect(step.state).toEqual(follow(1));
		expect(step.effects).toEqual([]);
		// Конец фразы: скрыть, но не пауза.
		expect(onFrame(step.state, 7000, cues).effects).toEqual([{ type: "hide" }]);
	});

	it("внешняя перемотка забывает цель своей", () => {
		expect(onExternal(follow(1, 1))).toEqual({ state: follow(1), effects: [] });
	});
});

describe("onMode, onPower, onReset", () => {
	it("«всегда» сразу показывает фразу под временем: на паузе кадров нет", () => {
		expect(onMode(IDLE, "always", 5500, cues)).toEqual({
			state: follow(1),
			effects: [{ type: "show", cue: cues[1] }],
		});
	});

	it("«всегда» отменяет подсмотр и отложенную паузу", () => {
		const step = onMode(peek(1), "always", 5500, cues);
		expect(step.state).toEqual(follow(1));
		expect(onFrame(step.state, 7000, cues).effects).toEqual([{ type: "hide" }]);
	});

	it("«на слух» скрывает фразу", () => {
		expect(onMode(follow(1), "hear", 5500, cues)).toEqual({
			state: IDLE,
			effects: [{ type: "hide" }],
		});
	});

	it("тот же режим и выключенное состояние ничего не меняют", () => {
		expect(onMode(follow(1), "always", 5500, cues).effects).toEqual([]);
		expect(onMode(peek(1), "hear", 5500, cues).effects).toEqual([]);
		expect(onMode(OFF, "always", 5500, cues)).toEqual({
			state: OFF,
			effects: [],
		});
	});

	it("включение — в выбранный режим, выключение скрывает всё", () => {
		expect(onPower(OFF, true, "hear", 5500, cues)).toEqual({
			state: IDLE,
			effects: [],
		});
		expect(onPower(OFF, true, "always", 5500, cues).state).toEqual(follow(1));
		expect(onPower(peek(1), false, "hear", 5500, cues)).toEqual({
			state: OFF,
			effects: [{ type: "hide" }],
		});
		expect(onPower(OFF, false, "hear", 5500, cues).effects).toEqual([]);
	});

	it("смена видео сохраняет режим", () => {
		expect(onReset(peek(1)).state).toEqual(IDLE);
		expect(onReset(follow(1, 1)).state).toEqual(follow(-1));
		expect(onReset(OFF)).toEqual({ state: OFF, effects: [] });
	});
});

describe("правый Shift: пауза и продолжение в обоих режимах (п. 104)", () => {
	const types = (step: { effects: { type: string }[] }) =>
		step.effects.map((e) => e.type);

	it("«на слух», видео играет — пауза; стоит — дальше", () => {
		expect(types(onKey(IDLE, "ShiftRight", 2000, cues, false))).toEqual([
			"pause",
		]);
		const step = onKey(IDLE, "ShiftRight", 2000, cues, true);
		expect(step.state).toEqual(IDLE);
		expect(types(step)).toEqual(["play"]);
	});

	it("подсмотр на паузе — дальше со скрытой фразой, как Пробел", () => {
		const step = onKey(peek(1, false), "ShiftRight", 6000, cues, true);
		expect(step.state).toEqual(IDLE);
		expect(types(step)).toEqual(["hide", "play"]);
	});

	it("подсмотр, фраза звучит — пауза сразу, фраза видна, своя пауза в конце отменена", () => {
		const step = onKey(peek(1), "ShiftRight", 5000, cues, false);
		expect(step.state).toEqual({ ...peek(1), awaitingPause: false });
		expect(types(step)).toEqual(["pause"]);
	});

	it("«всегда»: играет — пауза, стоит — дальше; показ не меняется", () => {
		const playing = onKey(follow(1), "ShiftRight", 5000, cues, false);
		expect(playing.state).toEqual(follow(1));
		expect(types(playing)).toEqual(["pause"]);
		expect(types(onKey(follow(1), "ShiftRight", 5000, cues, true))).toEqual([
			"play",
		]);
	});

	it("работает и без субтитров; выключено — уходит сайту", () => {
		expect(types(onKey(IDLE, "ShiftRight", 2000, [], false))).toEqual([
			"pause",
		]);
		expect(types(onKey(OFF, "ShiftRight", 2000, cues, false))).toEqual([
			"passThrough",
		]);
	});
});

describe("onCues: перенарезка автосубтитров на лету (этап 11b)", () => {
	// Было: две фразы [1000, 3000) и [3000, 6000). Стало: одна [1000, 6000) — LLM склеила.
	const before: Cue[] = [
		{ id: "0-4", startMs: 1000, endMs: 3000, text: "so we went" },
		{ id: "5-9", startMs: 3000, endMs: 6000, text: "down there" },
		{ id: "10-14", startMs: 7000, endMs: 9000, text: "later" },
	];
	const merged: Cue[] = [
		{ id: "0-9", startMs: 1000, endMs: 6000, text: "So we went down there." },
		{ id: "10-14", startMs: 7000, endMs: 9000, text: "later" },
	];
	const split: Cue[] = [
		{ id: "0-1", startMs: 1000, endMs: 2000, text: "So we." },
		{ id: "2-4", startMs: 2000, endMs: 3000, text: "Went." },
		...before.slice(1),
	];

	it("подсмотр звучит: фраза с текущим моментом, показ новой, пауза — в её конце", () => {
		const step = onCues(peek(1, true, true), before, merged, 4000);
		expect(step.state).toEqual({ ...peek(1, true, true), index: 0 });
		expect(step.effects).toEqual([{ type: "show", cue: merged[0] }]);
	});

	it("подсмотр звучит, фраза раскололась: держимся за текущий момент", () => {
		const step = onCues(peek(0, true, true), before, split, 2500);
		expect(step.state).toEqual({ ...peek(0, true, true), index: 1 });
		expect(step.effects).toEqual([{ type: "show", cue: split[1] }]);
	});

	it("перемотка подсмотра ещё не дошла: по началу показанной фразы", () => {
		const step = onCues(
			{ kind: "peek", index: 1, awaitingPause: true, arrived: false },
			before,
			merged,
			8000,
		);
		expect(step.state).toMatchObject({ index: 0 });
	});

	it("пауза подсмотра: по началу показанной фразы", () => {
		const step = onCues(peek(1, false), before, merged, 6000);
		expect(step.state).toEqual({ ...peek(1, false), index: 0 });
	});

	it("та же фраза — индекс поправлен, показ не трогаем", () => {
		const step = onCues(peek(2, false), before, merged, 9000);
		expect(step).toEqual({
			state: { ...peek(2, false), index: 1 },
			effects: [],
		});
	});

	it("«всегда»: показ — фраза под текущим моментом, цель перемотки переносится", () => {
		const step = onCues(follow(1), before, merged, 4000);
		expect(step).toEqual({
			state: follow(0),
			effects: [{ type: "show", cue: merged[0] }],
		});
		expect(onCues(follow(-1, 2), before, merged, 1500).state).toEqual(
			follow(1, 1),
		);
	});

	it("«на слух» без подсмотра и выключено — без изменений", () => {
		expect(onCues(IDLE, before, merged, 4000)).toEqual({
			state: IDLE,
			effects: [],
		});
		expect(onCues(OFF, before, merged, 4000)).toEqual({
			state: OFF,
			effects: [],
		});
	});
});

describe("«Проиграть» в панели (F7)", () => {
	const types = (step: ReturnType<typeof onReplay>) =>
		step.effects.map((e) => e.type);

	it("выключено и пустой список: ничего", () => {
		expect(onReplay(OFF, 5000, cues)).toEqual({ state: OFF, effects: [] });
		expect(onReplay(IDLE, 5000, [])).toEqual({ state: IDLE, effects: [] });
	});

	it("«на слух»: показ с паузой в конце", () => {
		const step = onReplay(IDLE, 5000, cues);
		expect(step.state).toEqual(peek(1, true, false));
		expect(types(step)).toEqual(["seek", "show", "play"]);
		expect(target(step)).toBe(1);
	});

	it("подсмотр другой фразы переходит на нужную", () => {
		const step = onReplay(peek(0, false), 5000, cues);
		expect(step.state).toEqual(peek(1, true, false));
		expect(target(step)).toBe(1);
	});

	it("«всегда»: перемотка, видео играет дальше", () => {
		const step = onReplay(follow(0), 5000, cues);
		expect(step.state).toEqual(follow(1, 1));
		expect(types(step)).toEqual(["seek", "show", "play"]);
	});

	it.each([
		["внутри новой фразы", 5500, 1],
		["между фразами — следующая", 4000, 1],
		["после всех — последняя", 20000, 2],
	])("фразы нарезаны заново: %s", (_, startMs, index) => {
		expect(onReplay(IDLE, startMs, cues).state).toEqual(
			peek(index, true, false),
		);
	});
});
