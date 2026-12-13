import type { Game } from "../game";
import type { Command } from "../runner";
import type { TalkCommand } from "../talk";

// Клавиши игры (F16). Esc ловит защита страницы.

export type Screen =
	| "start"
	| "listen"
	| "write"
	| "marked"
	| "finished"
	| "ad";

export function screenOf({ stage }: Game): Screen {
	switch (stage.kind) {
		case "lead":
		case "passing":
			return "listen";
		case "phrase":
		case "typing":
			return "write";
		case "suspended":
			return "ad";
		default:
			return stage.kind;
	}
}

export type KeyAction =
	| { type: "command"; command: Command }
	| { type: "begin" }
	| { type: "done" }
	| { type: "box"; to: "next" | "previous"; caret: "start" | "end" }
	| { type: "talk"; command: TalkCommand }
	| { type: "swallow" };

export interface KeyContext {
	screen: Screen;
	target: "box" | "button" | "other";
	/** Клетка под фокусом; текст выделен — каретка не в начале и не в конце. */
	box?: {
		last: boolean;
		empty: boolean;
		caretStart: boolean;
		caretEnd: boolean;
	};
	skippable: boolean;
	canBegin: boolean;
	missed: boolean;
	nextRound: boolean;
	/** Клип доигрывает под итогами. */
	outro: boolean;
	/** Есть ключ: вопросы ИИ. */
	talk: boolean;
}

type Press = Pick<
	KeyboardEvent,
	| "key"
	| "shiftKey"
	| "metaKey"
	| "ctrlKey"
	| "altKey"
	| "repeat"
	| "isComposing"
>;

const SWALLOW: KeyAction = { type: "swallow" };
const command = (name: Command): KeyAction => ({
	type: "command",
	command: name,
});
const PREVIOUS: KeyAction = { type: "box", to: "previous", caret: "end" };

function enter(event: Press, ctx: KeyContext): KeyAction | null {
	if (event.repeat) return SWALLOW;
	// Кнопку под фокусом нажмёт браузер.
	if (ctx.target === "button") return null;
	if (event.shiftKey && (ctx.screen === "write" || ctx.screen === "marked"))
		return command("muteLine");
	switch (ctx.screen) {
		case "start":
			return ctx.canBegin ? { type: "begin" } : SWALLOW;
		case "listen":
			return ctx.skippable ? command("skip") : SWALLOW;
		case "write":
			return command("check");
		case "marked":
			return command("next");
		case "finished":
			if (ctx.missed) return command("practiceMissed");
			return ctx.nextRound ? command("nextRound") : { type: "done" };
		case "ad":
			return SWALLOW;
	}
}

function inBox(
	event: Press,
	box: NonNullable<KeyContext["box"]>,
): KeyAction | null {
	switch (event.key) {
		case "Tab":
			return event.shiftKey
				? PREVIOUS
				: { type: "box", to: "next", caret: "end" };
		case " ":
			if (box.last) return null;
			if (box.empty || event.repeat) return SWALLOW;
			// Посреди слова пробел делит его: разложит `onInput`.
			return box.caretEnd ? { type: "box", to: "next", caret: "end" } : null;
		case "Backspace":
			return box.caretStart ? PREVIOUS : null;
		case "ArrowLeft":
			return box.caretStart && !event.shiftKey ? PREVIOUS : null;
		case "ArrowRight":
			return box.caretEnd && !event.shiftKey
				? { type: "box", to: "next", caret: "start" }
				: null;
		default:
			return null;
	}
}

/** Что сделать по клавише; `null` — не трогать. */
export function keyAction(event: Press, ctx: KeyContext): KeyAction | null {
	// Клавиши IME (Я9c): Enter и пробел, которыми выбирают иероглиф, стрелки по вариантам — его.
	// Chrome помечает их `isComposing`, а иногда — только `key: "Process"` (код 229).
	if (event.isComposing || event.key === "Process") return null;
	const writing = ctx.screen === "write";
	if (event.metaKey || event.ctrlKey || event.altKey) {
		const alone = event.altKey && !event.metaKey && !event.ctrlKey;
		if (event.key === "ArrowUp" && alone && !event.shiftKey && writing)
			return event.repeat ? SWALLOW : command("meaning");
		// Без перехвата ⌥↑ и ⌥↓ листают страницу.
		if (alone && !event.shiftKey && ctx.screen === "marked" && ctx.talk) {
			const talk =
				event.key === "ArrowUp"
					? "explain"
					: event.key === "ArrowDown"
						? "ask"
						: null;
			if (talk) return event.repeat ? SWALLOW : { type: "talk", command: talk };
		}
		if (event.key !== "Enter" || event.altKey || !writing) return null;
		return event.repeat ? SWALLOW : command("showMe");
	}
	if (event.key === "Enter") return enter(event, ctx);
	if (event.key === " " && ctx.screen === "finished" && ctx.outro) {
		if (ctx.target === "button") return null;
		return event.repeat ? SWALLOW : command("toggle");
	}
	if (event.key === "ArrowDown") {
		if (!writing && ctx.screen !== "marked" && ctx.screen !== "listen")
			return null;
		if (event.repeat) return SWALLOW;
		return command(event.shiftKey ? "slower" : "again");
	}
	if (event.key === "ArrowUp") {
		if (!writing) return null;
		if (event.repeat) return SWALLOW;
		return command(event.shiftKey ? "word" : "letter");
	}
	return writing && ctx.target === "box" && ctx.box
		? inBox(event, ctx.box)
		: null;
}
