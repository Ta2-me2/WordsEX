import { type Cue, cueAt, findCueAt, lastEndedBefore, textWidth } from "./cues";
import { askedAt, liveAt, soundingAt, untilSpoken } from "./hear-hint";

// Порог правила ← (С1): текущая фраза, если она началась не меньше 0,7 с назад.
export const BACK_THRESHOLD_MS = 700;

/** Видимость (F2): «на слух» — фраза видна только в подсмотре, «всегда» — по ходу видео. */
export type Mode = "hear" | "always";

export type NavKey =
	| "ArrowLeft"
	| "ArrowRight"
	| "ArrowDown"
	| "ArrowUp"
	| "Space"
	// Правый Shift: пауза и продолжение в обоих режимах (DECISIONS п. 104).
	| "ShiftRight";

export type NavState =
	// Выключено (F2): сайт работает как обычно.
	| { kind: "off" }
	// «На слух», ничего не показано.
	| { kind: "idle" }
	| { kind: "peek"; index: number; awaitingPause: boolean; arrived: boolean }
	| Glance
	// «Всегда»: `shown` — показанная фраза (-1 — ничего), `pending` — цель нашей перемотки, пока она не дошла.
	| { kind: "follow"; shown: number; pending: number | null };

/**
 * «На слух», текст виден, а фильм идёт (этап 35). Показ живёт в окне `[fromMs, untilMs)` времени
 * видео: на паузе он стоит, а перемотка сайта выносит кадр из окна — текст убирается сам.
 */
type Glance = { index: number; fromMs: number; untilMs: number } & (
	| {
			kind: "hint";
			/** Последняя фраза, договорённая к нажатию: ↑ без новой идёт на фразу раньше. */
			newest: number;
			/** Фраза под спрошенной: что говорят сейчас. */
			live: number | null;
	  }
	| {
			kind: "replay";
			/** Кадры дошли до цели перемотки. */
			arrived: boolean;
	  }
);

export type Effect =
	| { type: "seek"; ms: number }
	| { type: "play" }
	| { type: "pause" }
	| { type: "show"; cue: Cue }
	// Подсказка по ↑ (этап 35): прошлая фраза с переводом и та, что говорят сейчас. `turn` — клавиша
	// перелистнула на фразу раньше или позже: только тогда карусель едет.
	| { type: "hint"; asked: Cue; live: Cue | null; turn?: Turn }
	| { type: "hide" }
	// ↑: показать или скрыть перевод показанной фразы. Новая фраза приходит со скрытым (F3).
	| { type: "reveal" }
	| { type: "swallow" }
	| { type: "passThrough" };

/** Куда листают прошлые фразы: к более ранней или к более поздней. */
export type Turn = "back" | "forward";

export interface Step {
	state: NavState;
	effects: Effect[];
}

export const OFF: NavState = { kind: "off" };
export const IDLE: NavState = { kind: "idle" };

const SWALLOW: Effect = { type: "swallow" };
const PASS: Effect = { type: "passThrough" };
const REVEAL: Effect = { type: "reveal" };
const HIDE: Effect = { type: "hide" };

/** Сколько держать подсказку: строка — 4 с, две полные — 6 с. */
const HOLD_MS = 4000;
const LONG_HOLD_MS = 6000;
/** Знаков в строке субтитров (этап 36): длиннее — фраза занимает две. */
const LINE_WIDTH = 42;
/** Текст не уходит раньше, чем через столько после конца фразы: дочитать. */
const LINGER_MS = 1000;
/** ↑ ↑ подряд — всегда на фразу раньше, даже если между нажатиями договорили новую. */
const AGAIN_MS = 1000;

/** Сколько времени видео держать текст фразы на экране (этап 35). */
export function holdMs(cue: Cue): number {
	const second = (textWidth(cue.text) - LINE_WIDTH) / LINE_WIDTH;
	return HOLD_MS + (LONG_HOLD_MS - HOLD_MS) * Math.min(1, Math.max(0, second));
}

/** Текст виден, а фильм идёт: наведение ставит паузу, как во «всегда». */
export const isGlance = (state: NavState): state is Glance =>
	state.kind === "hint" || state.kind === "replay";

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

// Повтор без остановки: виден текст только этой фразы, после её конца он уходит сам. Следующие —
// снова на слух, даже если мотали на несколько фраз назад (решение пользователя 28.12.2026).
function replayFrom(index: number, cues: readonly Cue[]): Step {
	const cue = cueAt(cues, index);
	return {
		state: {
			kind: "replay",
			index,
			arrived: false,
			fromMs: cue.startMs,
			untilMs: cue.endMs + LINGER_MS,
		},
		effects: [
			{ type: "seek", ms: cue.startMs },
			{ type: "show", cue },
			{ type: "play" },
		],
	};
}

// Подсказка: спрошенная фраза с переводом поверх идущего фильма. Ни перемотки, ни паузы.
// `from` — фраза, с которой перелистнули; нет — текста не было, спрошенная приезжает из прошлого.
function hintAt(
	from: number | null,
	index: number,
	newest: number,
	nowMs: number,
	cues: readonly Cue[],
): Step {
	const readMs = nowMs + holdMs(cueAt(cues, index));
	return withLive(
		{
			kind: "hint",
			index,
			newest,
			live: null,
			fromMs: nowMs,
			untilMs: untilSpoken(readMs, LINGER_MS, cues),
		},
		nowMs,
		cues,
		from === null || index < from ? "back" : "forward",
	);
}

// Что говорят в этот момент — в состояние и на экран, под спрошенную.
function withLive(
	state: Glance & { kind: "hint" },
	nowMs: number,
	cues: readonly Cue[],
	turn?: Turn,
): Step {
	const live = liveAt(cues, nowMs, state.index);
	return {
		state: { ...state, live },
		effects: [
			{
				type: "hint",
				asked: cueAt(cues, state.index),
				live: live === null ? null : cueAt(cues, live),
				...(turn && { turn }),
			},
		],
	};
}

// «Всегда»: перемотка в начало фразы, видео играет дальше (F3).
function jumpTo(index: number, cues: readonly Cue[]): Step {
	const cue = cueAt(cues, index);
	return {
		state: { kind: "follow", shown: index, pending: index },
		effects: [
			{ type: "seek", ms: cue.startMs },
			{ type: "show", cue },
		],
	};
}

// «Всегда» без перемотки: показать то, что идёт сейчас. Кадров на паузе нет, поэтому сразу.
function followAt(nowMs: number, cues: readonly Cue[]): Step {
	const index = findCueAt(cues, nowMs);
	return {
		state: { kind: "follow", shown: index, pending: null },
		effects: [
			index >= 0 ? { type: "show", cue: cueAt(cues, index) } : { type: "hide" },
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

// ← в «всегда»: фраза и так видна, повтор текущей — ↓. Поэтому всегда фраза раньше,
// а между фразами — последняя закончившаяся, только что бывшая на экране (живая проверка 3a).
function prevTarget(cues: readonly Cue[], nowMs: number): number {
	const current = findCueAt(cues, nowMs);
	return current >= 0 ? Math.max(0, current - 1) : lastEndedBefore(cues, nowMs);
}

// Фраза, от которой считаются → и ↓ вне подсмотра.
const nextBase = (cues: readonly Cue[], nowMs: number) =>
	Math.max(findCueAt(cues, nowMs), lastEndedBefore(cues, nowMs));

// ↑ «на слух» без подсмотра: последняя договорённая фраза. Ещё раз ↑, пока новую не договорили, —
// на фразу раньше: в быстром диалоге нажатие опаздывает.
function hintKey(
	state: NavState & { kind: "idle" | "hint" },
	nowMs: number,
	cues: readonly Cue[],
): Step {
	const from = state.kind === "hint" ? state.index : null;
	const target = askedAt(cues, nowMs);
	if (
		state.kind === "hint" &&
		(target <= state.newest || nowMs - state.fromMs < AGAIN_MS)
	) {
		// Раньше первой фразы ничего нет: показанная остаётся.
		if (state.index === 0) return { state, effects: [SWALLOW] };
		return hintAt(from, state.index - 1, state.newest, nowMs, cues);
	}
	if (target < 0) return { state, effects: [SWALLOW] };
	return hintAt(from, target, target, nowMs, cues);
}

// ↓ после ↑: крупно, с переводом, — фраза, которую говорят сейчас. Уже на ней — читать ещё столько же.
function soundingKey(
	state: Glance & { kind: "hint" },
	nowMs: number,
	cues: readonly Cue[],
): Step {
	const target = soundingAt(cues, nowMs);
	const step = hintAt(state.index, target, target, nowMs, cues);
	return target === state.index
		? { state: step.state, effects: [SWALLOW] }
		: step;
}

function hearKey(
	state: NavState & { kind: "idle" | "peek" | "hint" | "replay" },
	key: NavKey,
	nowMs: number,
	cues: readonly Cue[],
	pause: boolean,
): Step {
	const shown = state.kind === "idle" ? null : state.index;
	const go = (index: number) =>
		pause ? showFrom(index, cues) : replayFrom(index, cues);
	switch (key) {
		case "ArrowUp":
			// Фраза повторяется с текстом: ↑ открывает её перевод.
			if (state.kind === "peek" || state.kind === "replay")
				return { state, effects: [REVEAL] };
			return hintKey(state, nowMs, cues);
		case "ArrowLeft":
		case "ArrowDown": {
			if (state.kind === "hint" && key === "ArrowDown")
				return soundingKey(state, nowMs, cues);
			if (shown === null) {
				const target = backTarget(cues, nowMs);
				return target < 0 ? { state, effects: [SWALLOW] } : go(target);
			}
			// Подсказки не хватило: ← играет ту фразу, которую спросили, а не ту, что идёт сейчас.
			const here = key === "ArrowDown" || state.kind === "hint";
			return go(here ? shown : Math.max(0, shown - 1));
		}
		case "ArrowRight": {
			// Фильм ушёл от подсказки вперёд: следующая — от текущего места, а не от неё.
			const base =
				state.kind === "peek" || state.kind === "replay"
					? state.index
					: nextBase(cues, nowMs);
			const next = base + 1;
			if (next >= cues.length) return { state, effects: [SWALLOW] };
			return go(next);
		}
		default:
			if (state.kind !== "peek") return { state, effects: [PASS] };
			return { state: IDLE, effects: [HIDE, { type: "play" }] };
	}
}

function followKey(
	state: NavState & { kind: "follow" },
	key: NavKey,
	nowMs: number,
	cues: readonly Cue[],
): Step {
	// Пока наша перемотка не дошла, время видео старое: считаем от её цели.
	const { pending } = state;
	let target: number;
	switch (key) {
		case "ArrowLeft":
			target =
				pending !== null ? Math.max(0, pending - 1) : prevTarget(cues, nowMs);
			break;
		case "ArrowRight":
			target = (pending ?? nextBase(cues, nowMs)) + 1;
			if (target >= cues.length) return { state, effects: [SWALLOW] };
			break;
		case "ArrowDown":
			target = pending ?? nextBase(cues, nowMs);
			break;
		// Перевод текущей строки; между строками показывать нечего.
		case "ArrowUp":
			return {
				state,
				effects: [(pending ?? state.shown) >= 0 ? REVEAL : SWALLOW],
			};
		default:
			return { state, effects: [PASS] };
	}
	if (target < 0) return { state, effects: [SWALLOW] };
	return jumpTo(target, cues);
}

/**
 * Правый Shift (DECISIONS п. 104): играет — пауза, стоит — дальше. Подсмотр на паузе
 * продолжается, как Пробелом, со скрытой фразой; пока фраза звучит — пауза сразу, фраза видна.
 */
function shiftKey(state: NavState, paused: boolean): Step {
	if (state.kind === "peek") {
		if (paused) return { state: IDLE, effects: [HIDE, { type: "play" }] };
		return {
			state: { ...state, awaitingPause: false },
			effects: [{ type: "pause" }],
		};
	}
	return { state, effects: [{ type: paused ? "play" : "pause" }] };
}

/**
 * Клавиша F3 в текущем режиме. `paused` — стоит ли видео: от него зависит правый Shift. `pause` —
 * настройка «пауза после фразы»: снята — ←, → и ↓ «на слух» повторяют фразу с текстом, а фильм
 * идёт дальше сам.
 */
export function onKey(
	state: NavState,
	key: NavKey,
	nowMs: number,
	cues: readonly Cue[],
	paused = false,
	pause = true,
): Step {
	if (state.kind === "off") return { state, effects: [PASS] };
	if (key === "ShiftRight") return shiftKey(state, paused);
	if (cues.length === 0) return { state, effects: [PASS] };
	return state.kind === "follow"
		? followKey(state, key, nowMs, cues)
		: hearKey(state, key, nowMs, cues, pause);
}

/** Смена режима (кнопка или E). Подсмотр отменяется вместе с отложенной паузой (F3). */
export function onMode(
	state: NavState,
	mode: Mode,
	nowMs: number,
	cues: readonly Cue[],
): Step {
	if (state.kind === "off") return { state, effects: [] };
	if (mode === "always")
		return state.kind === "follow"
			? { state, effects: [] }
			: followAt(nowMs, cues);
	if (state.kind !== "follow") return { state, effects: [] };
	return { state: IDLE, effects: [{ type: "hide" }] };
}

/** Вкл/выкл кнопкой в плеере (F2). */
export function onPower(
	state: NavState,
	on: boolean,
	mode: Mode,
	nowMs: number,
	cues: readonly Cue[],
): Step {
	if (!on)
		return {
			state: OFF,
			effects: state.kind === "off" ? [] : [{ type: "hide" }],
		};
	if (state.kind !== "off") return { state, effects: [] };
	return mode === "always"
		? followAt(nowMs, cues)
		: { state: IDLE, effects: [] };
}

/** Смена видео: режим остаётся, показанное сбрасывается до прихода новой дорожки. */
export function onReset(state: NavState): Step {
	if (state.kind === "off") return { state, effects: [] };
	const next: NavState =
		state.kind === "follow"
			? { kind: "follow", shown: -1, pending: null }
			: IDLE;
	return { state: next, effects: [{ type: "hide" }] };
}

// Фраза в момент `ms`, иначе ближайшая следующая, иначе последняя.
function nearestCue(cues: readonly Cue[], ms: number): number {
	const at = findCueAt(cues, ms);
	if (at >= 0) return at;
	const next = cues.findIndex((cue) => cue.startMs >= ms);
	return next >= 0 ? next : cues.length - 1;
}

/**
 * «Проиграть» в панели (F7). Фраза ищется по времени: id автосубтитров меняется при перенарезке.
 * «На слух» — как ←: с паузой в конце, если её не выключили; «всегда» — перемотка, видео играет
 * дальше.
 */
export function onReplay(
	state: NavState,
	startMs: number,
	cues: readonly Cue[],
	pause = true,
): Step {
	if (state.kind === "off" || !cues.length) return { state, effects: [] };
	const index = nearestCue(cues, startMs);
	if (state.kind !== "follow")
		return pause ? showFrom(index, cues) : replayFrom(index, cues);
	const step = jumpTo(index, cues);
	return { state: step.state, effects: [...step.effects, { type: "play" }] };
}

const sameCue = (a: Cue | undefined, b: Cue | undefined) =>
	a?.id === b?.id && a?.text === b?.text;

/**
 * Перенарезка автосубтитров посреди просмотра (этап 11b): пришли фразы LLM. Индексы состояния
 * переносятся на новые фразы по времени, показанная фраза заменяется новой. Подсмотр, который
 * уже звучит, держится за текущий момент: пауза встанет в конце новой фразы с ним.
 */
export function onCues(
	state: NavState,
	old: readonly Cue[],
	next: readonly Cue[],
	nowMs: number,
): Step {
	if (state.kind === "peek") {
		const cue = old[state.index];
		if (!cue || !next.length)
			return { state: IDLE, effects: [{ type: "hide" }] };
		const anchor =
			state.awaitingPause && state.arrived
				? Math.min(Math.max(nowMs, cue.startMs), cue.endMs - 1)
				: cue.startMs;
		const index = nearestCue(next, anchor);
		const shown = cueAt(next, index);
		return {
			state: { ...state, index },
			effects: sameCue(shown, cue) ? [] : [{ type: "show", cue: shown }],
		};
	}
	if (isGlance(state)) {
		const cue = old[state.index];
		if (!cue || !next.length) return { state: IDLE, effects: [HIDE] };
		const index = nearestCue(next, cue.startMs);
		const shown = cueAt(next, index);
		const moved: Glance = { ...state, index };
		// Фраза могла распасться на куски: границы показа — по её концу.
		const last = (i: number) =>
			Math.max(index, nearestCue(next, (old[i] ?? cue).endMs - 1));
		if (moved.kind === "hint")
			return withLive({ ...moved, newest: last(moved.newest) }, nowMs, next);
		return {
			state: moved,
			effects: sameCue(shown, cue) ? [] : [{ type: "show", cue: shown }],
		};
	}
	if (state.kind === "follow") {
		const target = state.pending !== null ? old[state.pending] : undefined;
		const pending =
			target && next.length ? nearestCue(next, target.startMs) : null;
		const shown = pending ?? findCueAt(next, nowMs);
		const before = old[state.shown];
		const after = next[shown];
		return {
			state: { kind: "follow", shown, pending },
			effects: sameCue(before, after)
				? []
				: [after ? { type: "show", cue: after } : { type: "hide" }],
		};
	}
	return { state, effects: [] };
}

// Запас вокруг фразы, в который должен попасть кадр после перемотки.
const ARRIVE_SLACK_MS = 250;

const nearCue = (cue: Cue, mediaMs: number) =>
	mediaMs >= cue.startMs - ARRIVE_SLACK_MS &&
	mediaMs < cue.endMs + ARRIVE_SLACK_MS;

function followFrame(
	state: NavState & { kind: "follow" },
	mediaMs: number,
	cues: readonly Cue[],
): Step {
	let { pending } = state;
	if (pending !== null) {
		const cue = cues[pending];
		// Кадр старой позиции до прихода перемотки — показ не трогаем.
		if (cue && !nearCue(cue, mediaMs)) return { state, effects: [] };
		// Пришли чуть раньше начала: фраза уже показана, ждём её начала.
		if (cue && mediaMs < cue.startMs) return { state, effects: [] };
		pending = null;
	}
	const index = findCueAt(cues, mediaMs);
	const next: NavState = { kind: "follow", shown: index, pending };
	if (index === state.shown) return { state: next, effects: [] };
	return {
		state: next,
		effects: [
			index >= 0 ? { type: "show", cue: cueAt(cues, index) } : { type: "hide" },
		],
	};
}

// Текст виден, а фильм идёт: убрать вовремя, у ↑ — сменить фразу под спрошенной.
function glanceFrame(
	state: Glance,
	mediaMs: number,
	cues: readonly Cue[],
	held: boolean,
): Step {
	let current = state;
	if (current.kind === "replay" && !current.arrived) {
		// Кадр старой позиции до прихода перемотки.
		if (!nearCue(cueAt(cues, current.index), mediaMs))
			return { state, effects: [] };
		current = { ...current, arrived: true };
	}
	// Мышь на тексте, а пауза при наведении выключена: читают — не убираем и не меняем.
	if (held) return { state: current, effects: [] };
	if (mediaMs < current.fromMs - ARRIVE_SLACK_MS || mediaMs >= current.untilMs)
		return { state: IDLE, effects: [HIDE] };
	if (
		current.kind === "hint" &&
		liveAt(cues, mediaMs, current.index) !== current.live
	)
		return withLive(current, mediaMs, cues);
	return { state: current, effects: [] };
}

// Кадр плеера. «На слух»: в конце показанной фразы ставим паузу, фраза остаётся видна.
// Пока кадры не дошли до фразы, это ещё старая позиция до перемотки: паузу не ставим.
// «Всегда»: показываем фразу под кадром. `held` — мышь на тексте.
export function onFrame(
	state: NavState,
	mediaMs: number,
	cues: readonly Cue[],
	held = false,
): Step {
	if (state.kind === "follow") return followFrame(state, mediaMs, cues);
	if (isGlance(state)) return glanceFrame(state, mediaMs, cues, held);
	if (state.kind !== "peek" || !state.awaitingPause)
		return { state, effects: [] };
	const cue = cueAt(cues, state.index);
	let current = state;
	if (!state.arrived) {
		if (!nearCue(cue, mediaMs)) return { state, effects: [] };
		current = { ...state, arrived: true };
	}
	if (mediaMs < cue.endMs) return { state: current, effects: [] };
	return {
		state: { ...current, awaitingPause: false },
		effects: [{ type: "pause" }],
	};
}

// play или перемотка не от расширения отменяют подсмотр вместе с отложенной паузой.
// В «всегда» показ поправят кадры, забываем только цель своей перемотки.
export function onExternal(state: NavState): Step {
	if (state.kind === "follow")
		return { state: { ...state, pending: null }, effects: [] };
	// Текст поверх идущего фильма: Пробел сайта его не убирает, а перемотку увидят кадры. Пока
	// своя перемотка не дошла, кадрам верить нельзя — как в подсмотре.
	if (state.kind === "replay" && !state.arrived)
		return { state: IDLE, effects: [HIDE] };
	if (state.kind !== "peek") return { state, effects: [] };
	return { state: IDLE, effects: [HIDE] };
}

/** Плеер забрали (сбор аудио, сдвиг субтитров): текст убираем сразу. */
export const onRelease = (state: NavState): Step =>
	isGlance(state) ? { state: IDLE, effects: [HIDE] } : onExternal(state);
