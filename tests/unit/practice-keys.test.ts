import { describe, expect, it } from "vitest";
import {
	type KeyContext,
	keyAction,
	type Screen,
} from "../../src/core/practice/ui/keys";

const MID = { last: false, empty: false, caretStart: false, caretEnd: false };
const press = (
	spec: string,
	ctx: Partial<KeyContext> = {},
	extra: object = {},
) => {
	const parts = spec.split("+");
	const key = parts.at(-1) ?? "";
	const action = keyAction(
		{
			key: key === "Space" ? " " : key,
			shiftKey: parts.includes("Shift"),
			metaKey: parts.includes("Meta"),
			ctrlKey: parts.includes("Ctrl"),
			altKey: parts.includes("Alt"),
			repeat: parts.includes("Repeat"),
			isComposing: false,
			...extra,
		},
		{
			screen: "write",
			target: "box",
			box: MID,
			skippable: false,
			canBegin: true,
			missed: false,
			nextRound: false,
			outro: false,
			talk: false,
			...ctx,
		},
	);
	if (!action) return null;
	if (action.type === "command") return action.command;
	if (action.type === "talk") return `talk/${action.command}`;
	return action.type === "box" ? `${action.to}/${action.caret}` : action.type;
};
const on = (screen: Screen, extra: Partial<KeyContext> = {}) => ({
	screen,
	target: "other" as const,
	...extra,
});
const at = (box: Partial<typeof MID>) => ({ box: { ...MID, ...box } });

describe("keyAction", () => {
	it("IME и сочетания не трогаем", () => {
		expect(press("Enter", {}, { isComposing: true })).toBeNull();
		for (const k of [
			"Meta+c",
			"Meta+v",
			"Ctrl+a",
			"Alt+ArrowLeft",
			"Alt+Enter",
			"Meta+ArrowDown",
			"Meta+Backspace",
		])
			expect(press(k, at({ caretStart: true }))).toBeNull();
	});

	it("⌘Return и ⌃Return — Show Me, только пока пишут", () => {
		expect(press("Meta+Enter")).toBe("showMe");
		expect(press("Ctrl+Enter")).toBe("showMe");
		expect(press("Meta+Repeat+Enter")).toBe("swallow");
		expect(press("Meta+Enter", on("marked"))).toBeNull();
	});

	it("⌥↑ — What It Means, только пока пишут и без других клавиш", () => {
		expect(press("Alt+ArrowUp")).toBe("meaning");
		expect(press("Alt+ArrowUp", on("write"))).toBe("meaning");
		expect(press("Alt+Repeat+ArrowUp")).toBe("swallow");
		for (const screen of [
			"start",
			"listen",
			"marked",
			"finished",
			"ad",
		] as const)
			expect(press("Alt+ArrowUp", on(screen))).toBeNull();
		for (const k of [
			"Alt+Shift+ArrowUp",
			"Alt+Meta+ArrowUp",
			"Alt+Ctrl+ArrowUp",
			"Meta+ArrowUp",
			"Ctrl+ArrowUp",
		])
			expect(press(k)).toBeNull();
	});

	it("⌥↑ и ⌥↓ на проверенной — вопросы ИИ, только с ключом (Д6)", () => {
		const marked = on("marked", { talk: true });
		expect(press("Alt+ArrowUp", marked)).toBe("talk/explain");
		expect(press("Alt+ArrowDown", marked)).toBe("talk/ask");
		expect(press("Alt+Repeat+ArrowUp", marked)).toBe("swallow");
		expect(press("Alt+Repeat+ArrowDown", marked)).toBe("swallow");
		// Без ключа — не перехватываем: листают страницу.
		expect(press("Alt+ArrowUp", on("marked"))).toBeNull();
		expect(press("Alt+ArrowDown", on("marked"))).toBeNull();
		// Пока пишут, ⌥↑ — по-прежнему What It Means.
		expect(press("Alt+ArrowUp", { talk: true })).toBe("meaning");
		expect(press("Alt+ArrowDown", { talk: true })).toBeNull();
		for (const screen of ["start", "listen", "finished", "ad"] as const) {
			expect(press("Alt+ArrowUp", on(screen, { talk: true }))).toBeNull();
			expect(press("Alt+ArrowDown", on(screen, { talk: true }))).toBeNull();
		}
		for (const k of [
			"Alt+Shift+ArrowUp",
			"Alt+Shift+ArrowDown",
			"Alt+Meta+ArrowUp",
			"Alt+Meta+ArrowDown",
			"Alt+Ctrl+ArrowUp",
			"Alt+Ctrl+ArrowDown",
		])
			expect(press(k, marked)).toBeNull();
	});

	it.each([
		["start", {}, "begin"],
		["start", { canBegin: false }, "swallow"],
		["listen", {}, "swallow"],
		["listen", { skippable: true }, "skip"],
		["write", {}, "check"],
		["marked", {}, "next"],
		["finished", { missed: true }, "practiceMissed"],
		["finished", { missed: true, nextRound: true }, "practiceMissed"],
		["finished", { nextRound: true }, "nextRound"],
		["finished", {}, "done"],
		["ad", {}, "swallow"],
	] as const)("Return: %s %o → %s", (screen, extra, want) => {
		expect(press("Enter", on(screen, extra))).toBe(want);
		expect(press("Repeat+Enter", on(screen, extra))).toBe("swallow");
		expect(press("Enter", { screen, ...extra, target: "button" })).toBeNull();
		expect(press("Repeat+Enter", { screen, ...extra, target: "button" })).toBe(
			"swallow",
		);
	});

	it("Пробел в итогах — пауза клипа, пока он доигрывает", () => {
		expect(press("Space", on("finished", { outro: true }))).toBe("toggle");
		expect(press("Repeat+Space", on("finished", { outro: true }))).toBe(
			"swallow",
		);
		expect(press("Space", on("finished"))).toBeNull();
		expect(
			press("Space", on("finished", { outro: true, target: "button" })),
		).toBeNull();
	});

	it("⇧Return — убрать строку, только на фразе", () => {
		expect(press("Shift+Enter")).toBe("muteLine");
		expect(press("Shift+Enter", on("marked"))).toBe("muteLine");
		expect(press("Shift+Repeat+Enter")).toBe("swallow");
		expect(press("Shift+Enter", on("start"))).toBe("begin");
		expect(press("Shift+Enter", on("finished"))).toBe("done");
		expect(press("Shift+Meta+Enter")).toBe("showMe");
	});

	it("↓ и ⇧↓, ↑ и ⇧↑", () => {
		for (const screen of ["write", "marked", "listen"] as const) {
			expect(press("ArrowDown", on(screen))).toBe("again");
			expect(press("Shift+ArrowDown", on(screen))).toBe("slower");
			expect(press("Repeat+ArrowDown", on(screen))).toBe("swallow");
		}
		for (const screen of ["start", "finished", "ad"] as const) {
			expect(press("ArrowDown", on(screen))).toBeNull();
			expect(press("ArrowUp", on(screen))).toBeNull();
		}
		expect(press("ArrowUp")).toBe("letter");
		expect(press("Shift+ArrowUp")).toBe("word");
		expect(press("Repeat+ArrowUp")).toBe("swallow");
		expect(press("ArrowUp", on("marked"))).toBeNull();
	});

	it("Tab ходит по клеткам; вне клетки — браузеру", () => {
		expect(press("Tab")).toBe("next/end");
		expect(press("Shift+Tab")).toBe("previous/end");
		expect(press("Tab", at({ last: true }))).toBe("next/end");
		expect(press("Tab", on("marked"))).toBeNull();
		expect(press("Tab", { target: "button" })).toBeNull();
	});

	it("Пробел", () => {
		expect(press("Space", at({ caretEnd: true }))).toBe("next/end");
		expect(press("Space")).toBeNull();
		expect(press("Space", at({ empty: true, caretEnd: true }))).toBe("swallow");
		expect(press("Repeat+Space", at({ caretEnd: true }))).toBe("swallow");
		expect(press("Space", at({ last: true, caretEnd: true }))).toBeNull();
		expect(press("Space", { target: "button" })).toBeNull();
	});

	it("Backspace и ←/→ на краях", () => {
		expect(press("Backspace", at({ caretStart: true }))).toBe("previous/end");
		expect(press("Backspace")).toBeNull();
		expect(press("ArrowLeft", at({ caretStart: true }))).toBe("previous/end");
		expect(press("ArrowRight", at({ caretEnd: true }))).toBe("next/start");
		expect(press("ArrowLeft")).toBeNull();
		expect(press("ArrowRight")).toBeNull();
		expect(press("Shift+ArrowLeft", at({ caretStart: true }))).toBeNull();
		expect(press("Shift+ArrowRight", at({ caretEnd: true }))).toBeNull();
	});

	it("буквы печатаются", () => {
		expect(press("k")).toBeNull();
		expect(press("k", on("marked"))).toBeNull();
	});
});

describe("ввод через IME (Я9c)", () => {
	it("Enter, пробел и стрелки во время набора — у IME: не проверяют и не двигают клетку", () => {
		for (const key of [
			"Enter",
			"Space",
			"ArrowUp",
			"ArrowDown",
			"ArrowLeft",
			"ArrowRight",
			"Tab",
			"Backspace",
		])
			expect(
				press(key, at({ caretEnd: true, caretStart: true }), {
					isComposing: true,
				}),
				key,
			).toBeNull();
	});

	it("клавиша с `key: Process` (код 229) — тоже IME", () => {
		for (const key of ["Process"])
			expect(press(key, at({ caretEnd: true }))).toBeNull();
	});

	it("набор закончен — Enter снова проверяет, пробел снова ведёт в следующую клетку", () => {
		expect(press("Enter")).toBe("check");
		expect(press("Space", at({ caretEnd: true }))).toBe("next/end");
	});
});
