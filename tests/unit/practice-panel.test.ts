// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Subtitles } from "../../src/core/episode-status";
import { buildDeck } from "../../src/core/practice/deck";
import { createPracticeRunner } from "../../src/core/practice/runner";
import { createPracticeSettings } from "../../src/core/practice/settings";
import { mountPracticePanel } from "../../src/core/practice/ui/mount";

const TRACK: Subtitles = {
	kind: "track",
	videoKey: "youtube:a",
	trackKey: "youtube:a:en.human",
	cues: 2,
};
const opened: (() => void)[] = [];
const tick = () => new Promise((done) => setTimeout(done));

function setup(
	opts: { asr?: boolean; speechLang?: string; texts?: string[] } = {},
) {
	const { asr = false, texts = ["Red cats sleep.", "Blue dogs."] } = opts;
	let paused = true;
	const subtitles = signal<Subtitles>(TRACK);
	const set = vi.fn(async () => {});
	const settings = createPracticeSettings({ get: async () => undefined, set });
	let at = 0;
	const runner = createPracticeRunner({
		player: {
			currentMs: () => 0,
			paused: () => paused,
			seek: () => {},
			play: () => {
				paused = false;
			},
			pause: () => {
				paused = true;
			},
		},
		slow: () => {},
		focus: (box) => panel.focusBox(box),
		now: () => {
			at += 2000;
			return at;
		},
	});
	const onStop = vi.fn();
	const panel = mountPracticePanel({
		title: "A clip",
		subtitles,
		asr,
		...(opts.speechLang && { speechLang: opts.speechLang }),
		deck: () =>
			buildDeck({
				cues: texts.map((text, k) => ({
					id: String(k),
					startMs: 5000 + k * 10_000,
					endMs: 7000 + k * 10_000,
					text,
				})),
				repeats: settings.value.peek().repeats,
				level: settings.value.peek().level,
				asr,
			}),
		settings,
		runner,
		blur: signal(false),
		onStop,
	});
	opened.push(() => panel.destroy());
	panel.focus();
	const shadow = panel.host.shadowRoot as ShadowRoot;
	const get = (id: string) =>
		shadow.querySelector<HTMLButtonElement>(`[data-testid="practice-${id}"]`);
	const active = () => shadow.activeElement as HTMLTextAreaElement;
	const boxes = () => [
		...shadow.querySelectorAll<HTMLTextAreaElement>("textarea"),
	];
	const key = async (name: string, init: KeyboardEventInit = {}) => {
		const event = new KeyboardEvent("keydown", {
			key: name,
			bubbles: true,
			composed: true,
			cancelable: true,
			...init,
		});
		(shadow.activeElement ?? shadow.querySelector(".root"))?.dispatchEvent(
			event,
		);
		await tick();
		return event.defaultPrevented;
	};
	// Как браузер: текст в поле под фокусом и событие `input`.
	const insert = async (text: string) => {
		const el = active();
		el.value += text;
		el.setSelectionRange(el.value.length, el.value.length);
		el.dispatchEvent(new InputEvent("input", { bubbles: true }));
		await tick();
	};
	return {
		panel,
		runner,
		shadow,
		subtitles,
		settings,
		set,
		onStop,
		get,
		active,
		boxes,
		key,
		insert,
		text: (id: string) => get(id)?.textContent ?? null,
		values: () => boxes().map((el) => el.value),
		hear: async (k: number) => {
			runner.frame(4800 + k * 10_000);
			runner.frame(7200 + k * 10_000);
			await tick();
		},
	};
}

async function play(opts: Parameters<typeof setup>[0] = {}) {
	const s = setup(opts);
	await s.key("Enter");
	await s.hear(0);
	return s;
}

afterEach(() => {
	for (const close of opened.splice(0)) close();
});

describe("стартовый экран", () => {
	it("сколько писать и когда «Start» доступен", async () => {
		const s = setup({ texts: ["Red cats", "Oh, yeah", "red cats"] });
		expect(s.text("status")).toBe("1 line");
		expect(s.get("start")?.disabled).toBe(false);
		s.get("repeats-type")?.click();
		await tick();
		expect(s.text("status")).toBe("2 lines");
		expect(s.set).toHaveBeenCalledTimes(1);
		s.runner.setAd(true);
		await tick();
		expect(s.get("start")?.disabled).toBe(true);
		s.runner.setAd(false);
		s.subtitles.value = { kind: "waiting" };
		await tick();
		expect(s.text("status")).toBe("Looking for subtitles…");
		expect(s.get("start")?.disabled).toBe(true);
		await s.key("Enter");
		expect(s.runner.deck.value).toBeNull();
		s.subtitles.value = { kind: "none" };
		await tick();
		expect(s.text("status")).toBe("no subtitles");
	});

	it("писать нечего", () => {
		const s = setup({ texts: ["Oh, yeah"] });
		expect(s.text("status")).toBe("Nothing to write here");
		expect(s.get("start")?.disabled).toBe(true);
	});

	it("предупреждения — только к месту", () => {
		const plain = setup({ speechLang: "en-US" });
		expect(plain.get("warn-asr")).toBeNull();
		expect(plain.get("warn-lang")).toBeNull();
		const odd = setup({ asr: true, speechLang: "ko" });
		expect(odd.get("warn-asr")).not.toBeNull();
		expect(odd.get("warn-lang")).not.toBeNull();
	});
});

describe("клетки", () => {
	it("Return начинает; фокус в первой клетке, слов фразы в DOM нет", async () => {
		const s = await play();
		expect(s.boxes()).toHaveLength(3);
		expect(s.active()).toBe(s.boxes()[0]);
		const root = s.shadow.querySelector(".root");
		expect(root?.outerHTML).not.toMatch(/red|cats|sleep/i);
		expect(s.text("progress")).toBe("Phrase 1 of 2");
	});

	it("вставка раскладывается, фокус — на следующей", async () => {
		const s = await play();
		await s.insert("red cats");
		expect(s.values()).toEqual(["red", "cats", ""]);
		expect(s.active()).toBe(s.boxes()[2]);
	});

	it("Пробел ведёт дальше сразу, в пустой — нет, в последней печатается", async () => {
		const s = await play();
		expect(await s.key(" ")).toBe(true);
		expect(s.active()).toBe(s.boxes()[0]);
		await s.insert("red");
		await s.key(" ");
		await s.insert("cats");
		await s.key(" ");
		expect(s.values()).toEqual(["red", "cats", ""]);
		await s.insert("sleep");
		expect(await s.key(" ")).toBe(false);
		await s.insert(" here");
		expect(s.values()).toEqual(["red", "cats", "sleep here"]);
		await s.key("Enter");
		expect(s.shadow.textContent).toContain("Nothing was said after that: here");
	});

	it("одни пробелы клетку не заполняют", async () => {
		const s = await play();
		await s.insert("  ");
		expect(s.values()).toEqual(["", "", ""]);
		await s.key("Enter");
		expect(s.get("marked")).toBeNull();
	});

	it("буква и слово по подсказке встают в клетку и берут фокус", async () => {
		const s = await play();
		await s.key("ArrowUp");
		expect(s.values()[0]).toBe("R");
		await s.key("ArrowUp", { shiftKey: true });
		expect(s.values()[0]).toBe("Red");
		await s.key("ArrowUp", { shiftKey: true });
		expect(s.active()).toBe(s.boxes()[1]);
		expect(s.active().selectionStart).toBe(4);
	});

	it("Show Me — слова в клетках, проверка отдельно", async () => {
		const s = await play();
		await s.key("Enter", { metaKey: true });
		expect(s.values()).toEqual(["Red", "cats", "sleep"]);
		expect(s.get("marked")).toBeNull();
		await s.key("Enter");
		expect(s.text("verdict")).toContain("Shown to you");
	});

	it("повтор фразы и реклама: написанное на месте, фокус возвращается", async () => {
		const s = await play();
		await s.insert("red");
		await s.key("ArrowDown");
		expect(s.values()[0]).toBe("red");
		expect(s.active()).toBe(s.boxes()[0]);
		s.runner.setAd(true);
		await tick();
		expect(s.boxes()).toHaveLength(0);
		expect(s.get("ad")).not.toBeNull();
		s.runner.setAd(false);
		await tick();
		expect(s.values()[0]).toBe("red");
		expect(s.active()).toBe(s.boxes()[0]);
		expect(s.active().getAttribute("autocorrect")).toBe("off");
	});

	it("Half: неспрошенные слова видны", async () => {
		const s = setup({ texts: ["Red cats sleep outside."] });
		s.get("level-half")?.click();
		await s.key("Enter");
		await s.hear(0);
		expect(s.boxes()).toHaveLength(2);
		expect(s.shadow.querySelectorAll(".given")).toHaveLength(2);
	});

	it("нажатие кнопки и пустого места фокус клетки не забирает", async () => {
		const s = await play();
		const down = (el: Element | null) => {
			const event = new MouseEvent("mousedown", {
				bubbles: true,
				cancelable: true,
			});
			el?.dispatchEvent(event);
			return event.defaultPrevented;
		};
		expect(down(s.get("again"))).toBe(true);
		expect(down(s.shadow.querySelector(".root"))).toBe(true);
		expect(down(s.boxes()[1] ?? null)).toBe(false);
		(s.shadow.querySelector(".root") as HTMLElement).focus();
		expect(await s.key("r")).toBe(false);
		expect(s.active()).toBe(s.boxes()[0]);
	});
});

describe("проверка и итоги", () => {
	it("метки, правильные слова, второй круг", async () => {
		const s = await play();
		await s.insert("red dogs");
		await s.key("Enter");
		const marks = [...s.shadow.querySelectorAll("[data-mark]")].map((el) => [
			el.getAttribute("data-mark"),
			el.querySelector(".text")?.textContent,
			el.querySelector(".expected")?.textContent,
		]);
		expect(marks).toEqual([
			["right", "red", ""],
			["wrong", "dogs", "cats"],
			["missing", "—", "sleep"],
		]);
		expect(s.text("verdict")).toBe("2 words to catch next time");
		expect(s.get("right")).toBeNull();
		await s.key("Enter");
		await s.hear(1);
		await s.insert("blue dogs");
		await s.key("Enter");
		expect(s.text("verdict")).toBe("Every word");
		await s.key("Enter");
		expect(s.text("total-phrases")).toContain("2");
		expect(s.text("total-accuracy")).toContain("60%");
		expect(s.text("missed")).toBe("Practice missed · 1");
		await s.key("Enter");
		await s.hear(0);
		expect(s.text("progress")).toBe("Missed 1 of 1");
		await s.insert("red cats sleep");
		await s.key("Enter");
		await s.key("Enter");
		expect(s.get("missed")).toBeNull();
		await s.key("Enter");
		expect(s.onStop).toHaveBeenCalledTimes(1);
	});

	it("«I was right» — у автосубтитров; Return на ней — не «Next»", async () => {
		const s = await play({ asr: true });
		await s.insert("bad cats sleep");
		await s.key("Enter");
		s.get("right")?.focus();
		expect(await s.key("Enter")).toBe(false);
		s.get("right")?.click();
		await tick();
		expect(s.text("verdict")).toBe("Counted as right");
		expect(s.get("right")?.getAttribute("aria-pressed")).toBe("true");
		expect(s.get("marked")).not.toBeNull();
	});

	it("слово по подсказке: верно, но спросится ещё раз", async () => {
		const s = await play();
		for (let i = 0; i < 3; i++) await s.key("ArrowUp", { shiftKey: true });
		await s.key("Enter");
		expect(s.text("verdict")).toBe("Every word · it will come round again");
	});

	it("повтор звучит с показанным текстом; «Done» и destroy", async () => {
		const s = await play({ texts: ["Red cats", "Red cats", "Blue dogs"] });
		await s.insert("red cats");
		await s.key("Enter");
		await s.key("Enter");
		s.runner.frame(15_500);
		await tick();
		expect(s.text("passing")).toBe("Red cats");
		expect(s.get("skip")).not.toBeNull();
		await s.key("Enter");
		await s.hear(2);
		await s.insert("blue dogs");
		await s.key("Enter");
		await s.key("Enter");
		s.get("done")?.click();
		expect(s.onStop).toHaveBeenCalledTimes(1);
		s.panel.destroy();
		expect(document.getElementById("words-ex-practice-panel")).toBeNull();
	});
});
