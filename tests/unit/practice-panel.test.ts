// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Subtitles } from "../../src/core/episode-status";
import type { LangCode } from "../../src/core/languages";
import { buildDeck } from "../../src/core/practice/deck";
import type { PracticeRow, SavedRun } from "../../src/core/practice/memory";
import { createPracticeRunner } from "../../src/core/practice/runner";
import { createPracticeSettings } from "../../src/core/practice/settings";
import { mountPracticePanel } from "../../src/core/practice/ui/mount";
import { clockText } from "../../src/core/practice/ui/StartScreen";
import { spentText } from "../../src/core/practice/ui/Summary";
import type { SceneAnswer } from "../../src/core/scene";
import type { PackState } from "../../src/core/translate-runner";
import type { ChatRequest, CueTranslation } from "../../src/core/translation";

const TRACK: Subtitles = {
	kind: "track",
	videoKey: "youtube:a",
	trackKey: "youtube:a:en.human",
	cues: 2,
};
const opened: (() => void)[] = [];
const tick = () => new Promise((done) => setTimeout(done));

function setup(
	opts: {
		asr?: boolean;
		speechLang?: string;
		texts?: string[];
		row?: PracticeRow;
		ready?: boolean;
		pack?: PackState;
		/** Ключ ИИ есть (Д6). */
		ai?: boolean;
		/** Язык колоды (Я9c). */
		lang?: LangCode;
	} = {},
) {
	const { asr = false, texts = ["Red cats sleep.", "Blue dogs."] } = opts;
	let paused = true;
	let now = 0;
	const subtitles = signal<Subtitles>(TRACK);
	const set = vi.fn(async () => {});
	const settings = createPracticeSettings({ get: async () => undefined, set });
	let at = 0;
	const runner = createPracticeRunner({
		player: {
			currentMs: () => now,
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
	const row = signal<PracticeRow | null>(opts.row ?? null);
	const ready = signal(opts.ready ?? true);
	const best = signal<{ value: number; fresh: boolean } | null>(null);
	const begun = vi.fn();
	const blur = signal(false);
	const translation = {
		status: signal<PackState>(opts.pack ?? { kind: "ready" }),
		translations: signal<ReadonlyMap<string, CueTranslation>>(new Map()),
		answer: vi.fn(),
		gesture: vi.fn(),
	};
	const onStop = vi.fn();
	const chat = vi.fn(
		async (req: ChatRequest): Promise<SceneAnswer> => ({
			kind: "text",
			text: `Ответ: ${req.turns.at(-1)?.text ?? ""}`,
			cached: false,
		}),
	);
	const panel = mountPracticePanel({
		title: "A clip",
		subtitles,
		asr,
		...(opts.speechLang && { speechLang: opts.speechLang }),
		deck: (muted, fromMs) =>
			buildDeck({
				muted,
				...(fromMs !== undefined && { fromMs }),
				cues: texts.map((text, k) => ({
					id: String(k),
					startMs: 5000 + k * 10_000,
					endMs: 7000 + k * 10_000,
					text,
				})),
				repeats: settings.value.peek().repeats,
				level: settings.value.peek().level,
				asr,
				...(opts.lang && { lang: opts.lang }),
			}),
		settings,
		runner,
		progress: {
			row,
			ready,
			best,
			begin: (totals, fresh) =>
				begun(totals, fresh, runner.deck.peek() !== null),
			setBlur: (on) => {
				blur.value = on;
			},
			setMuted: (muted) => {
				if (row.value) row.value = { ...row.value, muted };
			},
			destroy: () => {},
		},
		translation,
		...(opts.ai && { ai: { scene: { chat }, ready: signal(true) } }),
		blur,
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
		ready,
		best,
		begun,
		blur,
		translation,
		translate: async (byCue: Record<string, string>) => {
			translation.translations.value = new Map(
				Object.entries(byCue).map(([id, ru]) => [id, { ru, idioms: [] }]),
			);
			await tick();
		},
		row,
		onStop,
		chat,
		get,
		active,
		boxes,
		key,
		insert,
		text: (id: string) => get(id)?.textContent ?? null,
		values: () => boxes().map((el) => el.value),
		at: async (ms: number) => {
			now = ms;
			runner.frame(ms);
			await tick();
		},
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

	it("больше 40 строк — по 20", () => {
		const many = (n: number) =>
			Array.from({ length: n }, (_, i) => `Line w${i}`);
		expect(setup({ texts: many(40) }).text("status")).toBe("40 lines");
		expect(setup({ texts: many(41) }).text("status")).toBe(
			"41 lines, 20 at a time",
		);
	});

	it("с места: от 5 с, пока дальше есть что писать, не в рекламе", async () => {
		const s = setup();
		await s.at(4999);
		expect(s.get("here")).toBeNull();
		await s.at(5000);
		expect(s.text("here")).toBe("From 0:05");
		s.runner.setAd(true);
		await tick();
		expect(s.get("here")).toBeNull();
		s.runner.setAd(false);
		await s.at(17_000);
		expect(s.get("here")).toBeNull();
		await s.at(8000);
		s.get("here")?.click();
		await tick();
		expect(s.runner.game.value.stage).toMatchObject({
			kind: "lead",
			target: 1,
		});
	});

	it("ползунок: место за интро — главная кнопка и Return", async () => {
		const s = setup();
		s.runner.scrub();
		s.runner.jump(3000);
		await s.at(3000);
		expect(s.text("here")).toBe("Start from 0:03");
		expect(s.text("start")).toBe("From the beginning");
		expect(s.shadow.querySelectorAll(".main")).toHaveLength(1);
		expect(s.shadow.querySelector(".main")).toBe(s.get("here"));
		await s.at(8000);
		await s.key("Enter");
		expect(s.runner.game.value.stage).toMatchObject({ target: 1 });
		expect(s.begun.mock.calls[0]?.[0]).toMatchObject({ full: false });
	});

	it("clockText", () => {
		expect([5000, 83_999, 3_723_000].map(clockText)).toEqual([
			"0:05",
			"1:23",
			"1:02:03",
		]);
	});

	it("писать нечего", () => {
		const s = setup({ texts: ["Oh, yeah"] });
		expect(s.text("status")).toBe("Nothing to write here");
		expect(s.get("start")?.disabled).toBe(true);
	});

	it("предупреждения — только к месту", () => {
		// Язык звука приходит, только если он не язык субтитров (Я2a).
		const plain = setup({});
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
		expect(s.text("total-words")).toBe("3 of 5 words right");
		const strip = [...s.shadow.querySelectorAll<HTMLElement>(".strip i")];
		expect(strip.map((el) => [el.dataset.kind, el.title])).toEqual([
			["wrong", "Red cats sleep."],
			["right", "Blue dogs."],
		]);
		expect(
			["right", "help", "wrong"].map((kind) => s.text(`total-${kind}`)),
		).toEqual(["1 line right", "0 with help", "1 with mistakes"]);
		expect(s.text("total-best")).toBeNull();
		s.best.value = { value: 0.91, fresh: false };
		await tick();
		expect(s.text("total-best")).toBe("Best for this video: 91%");
		s.best.value = { value: 0.95, fresh: true };
		await tick();
		expect(s.text("total-best")).toBe("New best for this video: 95%");
		expect(s.text("missed")).toBe("Practice 1 line again");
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

	it("круги: Return — ошибки, потом следующий круг", async () => {
		const texts = Array.from({ length: 45 }, (_, i) => `line w${i}`);
		const s = setup({ texts });
		await s.key("Enter");
		for (let k = 0; k < 20; k++) {
			await s.hear(k);
			await s.insert(k === 6 ? "line no" : `line w${k}`);
			await s.key("Enter");
			await s.key("Enter");
		}
		expect(s.text("missed")).toBe("Practice 1 line again");
		expect(s.text("next-round")).toBe("Next 20");
		const main = () => s.shadow.querySelector(".main")?.textContent;
		expect(main()).toBe("Practice 1 line again");
		await s.key("Enter");
		await s.hear(6);
		await s.insert("line w6");
		await s.key("Enter");
		await s.key("Enter");
		expect(main()).toBe("Next 20");
		await s.key("Enter");
		expect(s.text("progress")).toBe("Round 2 of 3 · Phrase 21 of 45");
		expect(s.text("count")).toBe("Round 2 of 3 · 0 / 20");
		expect(s.active()).toBe(s.boxes()[0]);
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

describe("прошлый проход", () => {
	const spot = (k: number) => ({
		key: ["red cats sleep", "blue dogs"][k] ?? "",
		startMs: 5000 + k * 10_000,
		endMs: 7000 + k * 10_000,
	});
	const wrong = (k: number) => ({
		...spot(k),
		asked: 2,
		correct: 1,
		right: false,
		revealed: false,
		forgiven: false,
	});
	const rowOf = (run: Partial<SavedRun>): PracticeRow => ({
		key: "youtube:a:en.human",
		updatedAt: 1,
		lines: [],
		best: 0.857,
		run: {
			full: true,
			rounds: [spot(0)],
			round: 0,
			mode: "clip",
			results: false,
			last: spot(0),
			queue: [],
			answers: [wrong(0)],
			asked: 2,
			correct: 1,
			...run,
		},
	});

	it("«Start» ждёт памяти", async () => {
		const s = setup({ ready: false });
		expect(s.text("status")).toBe("Looking for subtitles…");
		expect(s.get("start")?.disabled).toBe(true);
		await s.key("Enter");
		expect(s.runner.deck.value).toBeNull();
		s.ready.value = true;
		await tick();
		expect(s.get("start")?.disabled).toBe(false);
		expect(s.get("continue")).toBeNull();
		expect(s.get("best")).toBeNull();
		await s.key("Enter");
		expect(s.begun).toHaveBeenCalledExactlyOnceWith(
			{ full: true, asked: 0, correct: 0 },
			true,
			false,
		);
	});

	it("клип: Return продолжает", async () => {
		const s = setup({ row: rowOf({}) });
		expect(s.text("best")).toBe("Best 86%");
		expect(s.text("continue")).toBe("Continue from 2");
		expect(s.text("start")).toBe("Start over");
		expect(s.shadow.querySelector(".main")).toBe(s.get("continue"));
		await s.key("Enter");
		expect(s.text("progress")).toBe("Phrase 2 of 2");
		expect(s.begun).toHaveBeenCalledExactlyOnceWith(
			{ full: true, asked: 2, correct: 1 },
			false,
			false,
		);
	});

	it("ошибки", async () => {
		const s = setup({
			row: rowOf({ mode: "missed", last: null, queue: [spot(0), spot(1)] }),
		});
		expect(s.text("continue")).toBe("Continue missed · 2");
		s.get("continue")?.click();
		await tick();
		expect(s.text("progress")).toBe("Missed 2 of 3");
	});

	it("итоги", async () => {
		const s = setup({ row: rowOf({ results: true, last: null }) });
		expect(s.text("continue")).toBe("Back to results");
		await s.key("Enter");
		expect(s.text("missed")).toBe("Practice 1 line again");
	});

	it("«Start over» и «From» — новый проход", async () => {
		const a = setup({ row: rowOf({}) });
		a.get("start")?.click();
		expect(a.begun.mock.calls[0]?.slice(0, 2)).toEqual([
			{ full: true, asked: 0, correct: 0 },
			true,
		]);
		const b = setup({ row: rowOf({}) });
		await b.at(8000);
		b.get("here")?.click();
		expect(b.begun.mock.calls[0]?.slice(0, 2)).toEqual([
			{ full: false, asked: 0, correct: 0 },
			true,
		]);
	});

	it("переключатель размытия идёт через память", () => {
		const s = setup();
		s.get("blur")?.click();
		expect(s.blur.value).toBe(true);
	});
});

describe("убрать слово и строку", () => {
	const texts = ["Brrr red cats", "Blue brrr", "Green birds"];
	const cross = (s: ReturnType<typeof setup>, i: number) =>
		s.shadow.querySelectorAll<HTMLButtonElement>(
			'[data-testid="practice-mute-word"]',
		)[i];

	it("✕ на клетке: слово видно, написанное цело, фокус в клетке", async () => {
		const s = await play({ texts });
		await s.insert("x");
		await s.key(" ");
		await s.insert("red");
		s.boxes()[0]?.focus();
		cross(s, 0)?.click();
		await tick();
		expect(s.values()).toEqual(["red", ""]);
		expect(s.shadow.querySelector(".given")?.textContent).toBe("Brrr");
		expect(s.active()).toBe(s.boxes()[1]);
		expect(s.runner.game.value.muted.words).toEqual(["brrr"]);
		await s.insert("cats");
		await s.key("Enter");
		expect(s.text("verdict")).toBe("Every word");
		await s.key("Enter");
		await s.hear(1);
		expect(s.boxes()).toHaveLength(1);
	});

	it("до проверки в крестике нет самого слова", async () => {
		const s = await play({ texts });
		expect(s.shadow.querySelector(".root")?.innerHTML).not.toMatch(/cats/i);
	});

	it("✕ на проверенном — ошибка снята", async () => {
		const s = await play({ texts });
		await s.key("Tab");
		await s.insert("red cats");
		await s.key("Enter");
		expect(s.text("verdict")).toBe("1 word to catch next time");
		cross(s, 0)?.click();
		await tick();
		expect(s.text("verdict")).toBe("Every word");
	});

	it("⇧Return — мимо строки, в итогах её нет", async () => {
		const s = await play({ texts });
		await s.key("Enter", { shiftKey: true });
		expect(s.runner.game.value.muted.lines).toEqual(["brrr red cats"]);
		for (const [k, text] of [
			[1, "blue brrr"],
			[2, "green birds"],
		] as const) {
			await s.hear(k);
			await s.insert(text);
			await s.key("Enter");
			await s.key("Enter");
		}
		expect(s.text("total-phrases")).toContain("2");
		expect(s.text("total-accuracy")).toContain("100%");
		expect(s.text("missed")).toBeNull();
	});

	it("на старте видно, что убрано, и можно вернуть", async () => {
		const s = setup({
			texts,
			row: {
				key: "youtube:a:en.human",
				updatedAt: 1,
				lines: [],
				muted: { words: ["brrr"], lines: ["green birds"] },
			},
		});
		expect(s.text("status")).toBe("2 lines");
		expect(s.text("muted")).toContain("brrr ↩green birds ↩");
		s.get("unmute")?.click();
		await tick();
		expect(s.row.value?.muted).toEqual({ words: [], lines: ["green birds"] });
		s.get("unmute")?.click();
		await tick();
		expect(s.text("status")).toBe("3 lines");
		expect(s.get("muted")).toBeNull();
	});

	it("напевка на виду и приглушена, убрать её нельзя", async () => {
		const s = await play({ texts: ["Harbor ooh na-na", "Blue dogs"] });
		expect(s.boxes()).toHaveLength(1);
		expect(
			[...s.shadow.querySelectorAll(".sound")].map((el) => el.textContent),
		).toEqual(["ooh", "na-na"]);
	});
});

describe("меню помощи", () => {
	const names = (s: ReturnType<typeof setup>) =>
		[...s.shadow.querySelectorAll(".menu button span")].map(
			(el) => el.textContent,
		);
	const footer = (s: ReturnType<typeof setup>) =>
		[...s.shadow.querySelectorAll("footer > button, footer > .help")].length;
	const toggle = async (s: ReturnType<typeof setup>) => {
		s.get("help")?.click();
		await tick();
	};

	it("в ряду три кнопки, остальное в меню с клавишами", async () => {
		const s = await play();
		expect(footer(s)).toBe(3);
		expect(s.get("letter")).toBeNull();
		expect(s.text("again")).toBe("Again ↓");
		expect(s.get("help")?.querySelector(".chevron")).not.toBeNull();
		await toggle(s);
		expect(names(s)).toEqual([
			"A letter",
			"A word",
			"What it means",
			"Show me",
			"Slower",
			"Skip line",
		]);
		expect(s.text("word")).toBe("A word⇧↑");
		await toggle(s);
		expect(s.get("menu")).toBeNull();
	});

	it("пункт делает своё, закрывает меню и возвращает фокус", async () => {
		const s = await play();
		await toggle(s);
		s.get("word")?.focus();
		s.get("word")?.click();
		await tick();
		expect(s.values()[0]).toBe("Red");
		expect(s.get("menu")).toBeNull();
		expect(s.active()).toBe(s.boxes()[0]);
	});

	it("Show me, Slower и Skip line из меню", async () => {
		const a = await play();
		await toggle(a);
		a.get("show")?.click();
		await tick();
		expect(a.values()).toEqual(["Red", "cats", "sleep"]);
		await toggle(a);
		a.get("slower")?.click();
		expect(a.runner.game.value.stage).toMatchObject({ slow: true });
		const b = await play();
		await toggle(b);
		b.get("mute-line")?.click();
		expect(b.runner.game.value.muted.lines).toEqual(["red cats sleep"]);
	});

	it("после проверки — Slower и Skip line", async () => {
		const s = await play();
		await s.insert("red");
		await s.key("Enter");
		expect(footer(s)).toBe(3);
		expect(s.get("help")?.getAttribute("aria-label")).toBe("More");
		await toggle(s);
		expect(names(s)).toEqual(["Slower", "Skip line"]);
	});

	it("закрывают клавиша, нажатие мимо, новая фраза и Esc", async () => {
		const s = await play();
		await toggle(s);
		await s.key("r");
		expect(s.get("menu")).toBeNull();
		await toggle(s);
		s.shadow
			.querySelector(".words")
			?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
		await tick();
		expect(s.get("menu")).toBeNull();
		await toggle(s);
		expect(s.panel.escape()).toBe(true);
		expect(s.panel.escape()).toBe(false);
		await s.insert("red");
		await toggle(s);
		s.runner.send("check");
		await tick();
		expect(s.get("menu")).toBeNull();
	});
});

describe("ИИ в игре (Д6)", () => {
	const names = (s: ReturnType<typeof setup>) =>
		[...s.shadow.querySelectorAll(".menu button span")].map(
			(el) => el.textContent,
		);
	const footer = (s: ReturnType<typeof setup>) =>
		[...s.shadow.querySelectorAll("footer > button, footer > .help")].length;
	const card = (s: ReturnType<typeof setup>) =>
		s.shadow.querySelector('[data-testid="practice-chat"]');
	const input = (s: ReturnType<typeof setup>) =>
		s.shadow.querySelector<HTMLInputElement>('[data-testid="chat-input"]');
	const root = (s: ReturnType<typeof setup>) => s.shadow.querySelector(".root");
	const marked = async (opts: Parameters<typeof setup>[0], typed: string) => {
		const s = await play(opts);
		await s.insert(typed);
		await s.key("Enter");
		return s;
	};
	const menu = async (s: ReturnType<typeof setup>) => {
		s.get("help")?.click();
		await tick();
		return names(s);
	};

	it("без ключа — пунктов нет, ⌥↑ и ⌥↓ не перехватываются", async () => {
		const s = await marked({}, "red dogs");
		expect(await menu(s)).toEqual(["Slower", "Skip line"]);
		expect(await s.key("ArrowUp", { altKey: true })).toBe(false);
		expect(await s.key("ArrowDown", { altKey: true })).toBe(false);
		expect(card(s)).toBeNull();
		expect(s.chat).not.toHaveBeenCalled();
	});

	it("с ключом и ошибкой — оба пункта; всё верно — только вопрос", async () => {
		const s = await marked({ ai: true }, "red dogs");
		expect(footer(s)).toBe(3);
		expect(await menu(s)).toEqual([
			"Explain my mistakes",
			"Ask about this line",
			"Slower",
			"Skip line",
		]);
		const right = await marked({ ai: true }, "red cats sleep");
		expect(await menu(right)).toEqual([
			"Ask about this line",
			"Slower",
			"Skip line",
		]);
	});

	it("«Explain my mistakes» из меню — карточка, меню закрыто, фокус на панели", async () => {
		const s = await marked({ ai: true }, "red dogs");
		await menu(s);
		s.get("explain")?.focus();
		s.get("explain")?.click();
		await tick();
		expect(card(s)).not.toBeNull();
		expect(s.get("menu")).toBeNull();
		expect(s.shadow.activeElement).toBe(root(s));
		expect(s.chat).toHaveBeenCalledTimes(1);
		expect(s.chat.mock.calls[0]?.[0].dictation).toContain(
			"expected “cats”, typed “dogs”",
		);
		await vi.waitFor(() =>
			expect(
				s.shadow.querySelector('[data-testid="chat-question"]')?.textContent,
			).toBe("Explain my mistakes"),
		);
		expect(await menu(s)).toEqual([
			"Ask about this line",
			"Slower",
			"Skip line",
		]);
	});

	it("⌥↓ — поле вопроса; Enter спрашивает, Esc закрывает", async () => {
		const s = await marked({ ai: true }, "red dogs");
		expect(await s.key("ArrowDown", { altKey: true })).toBe(true);
		await vi.waitFor(() => expect(s.shadow.activeElement).toBe(input(s)));
		const field = input(s);
		if (!field) throw new Error("нет поля");
		field.value = "Why?";
		field.dispatchEvent(new InputEvent("input", { bubbles: true }));
		await tick();
		await s.key("Enter");
		expect(s.chat).toHaveBeenCalledTimes(1);
		expect(s.chat.mock.calls[0]?.[0].turns).toEqual([
			{ role: "user", text: "Why?" },
		]);
		expect(s.runner.game.value.stage.kind).toBe("marked");
		expect(s.panel.escape()).toBe(true);
		await tick();
		expect(input(s)).toBeNull();
		expect(s.shadow.activeElement).toBe(root(s));
		expect(s.panel.escape()).toBe(false);
		expect(card(s)).not.toBeNull();
	});

	it("⌥↑ — объяснение; Return — следующая фраза без карточки", async () => {
		const s = await marked({ ai: true }, "red dogs");
		expect(await s.key("ArrowUp", { altKey: true })).toBe(true);
		expect(s.chat).toHaveBeenCalledTimes(1);
		expect(card(s)).not.toBeNull();
		await s.key("Enter");
		expect(s.runner.game.value.stage.kind).not.toBe("marked");
		expect(card(s)).toBeNull();
	});

	it("реклама прячет карточку, потом она на месте", async () => {
		const s = await marked({ ai: true }, "red dogs");
		await s.key("ArrowUp", { altKey: true });
		expect(card(s)).not.toBeNull();
		s.runner.setAd(true);
		await tick();
		expect(s.get("ad")).not.toBeNull();
		expect(card(s)).toBeNull();
		s.runner.setAd(false);
		await tick();
		expect(card(s)).not.toBeNull();
		expect(s.chat).toHaveBeenCalledTimes(1);
	});
});

describe("время в итогах", () => {
	it("spentText", () => {
		expect([0, 40_400, 60_000, 460_000, 3_780_000].map(spentText)).toEqual([
			"0 s",
			"40 s",
			"1 min 0 s",
			"7 min 40 s",
			"1 h 3 min",
		]);
	});
});

describe("полоска", () => {
	const width = (s: ReturnType<typeof setup>) =>
		s.shadow.querySelector<HTMLElement>(".bar i")?.style.width;
	it("до старта её нет; дальше — по строкам и не назад", async () => {
		const texts = ["red cats", "blue dogs", "red cats", "green birds"];
		const s = setup({ texts });
		expect(s.get("bar")).toBeNull();
		await s.key("Enter");
		await s.hear(0);
		expect(width(s)).toBe("0%");
		expect(s.text("count")).toBe("0 / 3");
		await s.insert("zzz");
		await s.key("Enter");
		const first = width(s);
		expect(first).toBe("33%");
		expect(s.text("count")).toBe("1 / 3");
		// Ошибка вернула повтор строки: остаток вырос, полоска на месте.
		await s.key("Enter");
		expect(width(s)).toBe(first);
		expect(s.text("count")).toBe("1 / 4");
		for (const [k, text] of [
			[1, "blue dogs"],
			[2, "red cats"],
			[3, "green birds"],
		] as const) {
			await s.hear(k);
			await s.insert(text);
			await s.key("Enter");
			if (k === 3) expect(width(s)).toBe("100%");
			await s.key("Enter");
		}
		expect(width(s)).toBe("100%");
		expect(s.get("bar")?.getAttribute("aria-valuenow")).toBe("100");
		expect(s.get("count")).toBeNull();
	});
});

const ASK: PackState = {
	kind: "confirm",
	by: "Claude",
	cost: { tokens: 1000, usd: 0.02 },
};

describe("вопрос о переводе на старте", () => {
	it("«Yes» — ответ, фокус возвращается панели", async () => {
		const s = setup({ pack: ASK });
		expect(s.text("ask")).toContain("Translate the episode with Claude?");
		s.get("ask-yes")?.focus();
		s.get("ask-yes")?.click();
		expect(s.translation.answer).toHaveBeenCalledExactlyOnceWith(true);
		expect(s.shadow.activeElement).toBe(s.shadow.querySelector(".root"));
		s.translation.status.value = { kind: "ready" };
		await tick();
		expect(s.get("ask")).toBeNull();
	});

	it("«No, free» — только когда бесплатный есть", () => {
		const s = setup({ pack: ASK });
		s.get("ask-no")?.click();
		expect(s.translation.answer).toHaveBeenCalledExactlyOnceWith(false);
		expect(setup({ pack: { ...ASK, noFree: true } }).get("ask-no")).toBeNull();
	});

	it("пакет Chrome — «Download», дальше ход; ключ — пояснение", async () => {
		const s = setup({ pack: { kind: "needs-download" } });
		s.get("ask-download")?.click();
		expect(s.translation.gesture).toHaveBeenCalledTimes(1);
		s.translation.status.value = { kind: "downloading", progress: 0.5 };
		await tick();
		expect(s.text("ask-note")).toContain("50%");
		const key = setup({ pack: { kind: "needs-key", vendor: "Gemini" } });
		expect(key.text("ask-note")).toContain("Gemini key needed");
	});

	it("готов, проверяется или субтитров нет — молчим", async () => {
		for (const kind of ["ready", "checking"] as const) {
			const s = setup({ pack: { kind } });
			expect(s.get("ask") ?? s.get("ask-note")).toBeNull();
		}
		const s = setup({ pack: ASK });
		s.subtitles.value = { kind: "none" };
		await tick();
		expect(s.get("ask")).toBeNull();
	});

	it("Return при висящем вопросе начинает", async () => {
		const s = setup({ pack: ASK });
		await s.key("Enter");
		expect(s.runner.deck.value).not.toBeNull();
		expect(s.translation.answer).not.toHaveBeenCalled();
	});
});

describe("перевод фразы", () => {
	const RU = { "0": "Рыжие коты спят.", "1": "Синие псы." };

	it("до проверки — только по ⌥↑; фокус в клетке", async () => {
		const s = await play();
		await s.translate(RU);
		expect(s.shadow.querySelector(".root")?.textContent).not.toContain("коты");
		expect(await s.key("ArrowUp", { altKey: true })).toBe(true);
		expect(s.text("translation")).toBe(RU["0"]);
		expect(s.active()).toBe(s.boxes()[0]);
		await s.insert("red cats sleep");
		await s.key("Enter");
		expect(s.text("verdict")).toBe("Every word");
		expect(s.text("translation")).toBe(RU["0"]);
		await s.key("Enter");
		await s.hear(1);
		expect(s.get("translation")).toBeNull();
	});

	it("пункт меню делает то же", async () => {
		const s = await play();
		await s.translate(RU);
		s.get("help")?.click();
		await tick();
		s.get("meaning")?.click();
		await tick();
		expect(s.text("translation")).toBe(RU["0"]);
		expect(s.get("menu")).toBeNull();
	});

	it("ещё не перевели: по ⌥↑ — «Translating…», на проверенной пусто", async () => {
		const s = await play();
		await s.key("Enter", { metaKey: true });
		await s.key("Enter");
		expect(s.get("translation")).toBeNull();
		await s.key("Enter");
		await s.hear(1);
		await s.key("ArrowUp", { altKey: true });
		expect(s.text("translation")).toBe("Translating…");
		await s.translate(RU);
		expect(s.text("translation")).toBe(RU["1"]);
	});

	it("вопрос без ответа: по ⌥↑ — на месте перевода, сам не напоминает", async () => {
		const s = await play({ pack: ASK });
		expect(s.get("ask")).toBeNull();
		await s.key("ArrowUp", { altKey: true });
		expect(s.get("ask")).not.toBeNull();
		expect(s.get("translation")).toBeNull();
		s.get("ask-no")?.click();
		expect(s.translation.answer).toHaveBeenCalledExactlyOnceWith(false);
		expect(s.active()).toBe(s.boxes()[0]);
		await s.insert("red cats sleep");
		await s.key("Enter");
		await s.key("Enter");
		await s.hear(1);
		await s.insert("blue dogs");
		await s.key("Enter");
		expect(s.get("marked")).not.toBeNull();
		expect(s.get("ask") ?? s.get("translation")).toBeNull();
	});

	it("запасной перевод: кто и почему — в подсказке", async () => {
		const s = await play();
		s.translation.translations.value = new Map([
			["0", { ru: "Коты.", idioms: [], fallback: "limit" as const }],
		]);
		await s.key("ArrowUp", { altKey: true });
		expect(s.get("translation")?.title).toContain("Free Chrome translation");
	});
});

describe("японский и китайский клип: ввод через IME (Я9c)", () => {
	// Как IME в Chrome: `compositionstart`, `input` с `isComposing`, Enter выбора — тоже с ним,
	// в конце `compositionend`.
	async function compose(
		s: Awaited<ReturnType<typeof play>>,
		steps: string[],
		final: string,
	) {
		const el = s.active();
		el.dispatchEvent(
			new CompositionEvent("compositionstart", { bubbles: true }),
		);
		for (const text of steps) {
			el.value = text;
			el.dispatchEvent(
				new InputEvent("input", { bubbles: true, isComposing: true }),
			);
			await tick();
		}
		const enter = await s.key("Enter", { isComposing: true });
		const space = await s.key(" ", { isComposing: true });
		// Chrome: последний `input` набора — с итоговым текстом и `isComposing`, потом `compositionend`.
		el.value = final;
		el.dispatchEvent(
			new InputEvent("input", { bubbles: true, isComposing: true }),
		);
		el.dispatchEvent(
			new CompositionEvent("compositionend", { bubbles: true, data: final }),
		);
		await tick();
		return { enter, space };
	}

	it("посреди набора клетка не меняется и не проверяется; фраза одним набором раскладывается по клеткам", async () => {
		const s = await play({
			texts: ["日本語を勉強しています。", "コーヒーを飲みました。"],
			lang: "ja",
		});
		expect(s.boxes()).toHaveLength(4);
		const { enter, space } = await compose(
			s,
			["に", "にほんご", "日本語を"],
			"日本語を勉強しています",
		);
		// Enter и пробел у IME: браузер отдаёт их ему, проверки нет.
		expect(enter).toBe(false);
		expect(space).toBe(false);
		expect(s.get("marked")).toBeNull();
		expect(s.values()).toEqual(["日本語", "を", "勉強", "しています"]);
		await s.key("Enter");
		expect(s.text("verdict")).not.toBe("");
		expect(s.shadow.querySelectorAll('[data-mark="right"]').length).toBe(4);
	});

	it("фраза кусками: кусок кончился посреди слова — фокус на нём, следующий кусок дописывает слово", async () => {
		const s = await play({
			texts: ["日本語を勉強しています。", "コーヒーを飲みました。"],
			lang: "ja",
		});
		await compose(s, ["にほんご"], "日本語を");
		expect(s.values()).toEqual(["日本語", "を", "", ""]);
		expect(s.active()).toBe(s.boxes()[1]);
		await compose(s, ["べんきょう"], "を勉強し");
		expect(s.values()).toEqual(["日本語", "を", "勉強", "し"]);
		expect(s.active()).toBe(s.boxes()[3]);
		await compose(s, ["ています"], "しています");
		expect(s.values()).toEqual(["日本語", "を", "勉強", "しています"]);
		await s.key("Enter");
		expect(s.shadow.querySelectorAll('[data-mark="right"]').length).toBe(4);
	});

	it("одно слово набором — остаётся в своей клетке", async () => {
		const s = await play({ texts: ["我今天去学校。", "好。"], lang: "zh" });
		await compose(s, ["wo", "我"], "我");
		expect(s.values()).toEqual(["我", "", "", ""]);
		expect(s.active()).toBe(s.boxes()[0]);
	});
});

describe("ширина клетки (Я9c)", () => {
	it("знак полной ширины шире латинской буквы; потолок прежний", async () => {
		const { boxWidth } = await import("../../src/core/practice/ui/WordBox");
		expect(boxWidth("ab")).toBe(62);
		expect(boxWidth("しています")).toBe(5 * 26 + 26);
		expect(boxWidth("勉強")).toBeGreaterThan(boxWidth("ab"));
		expect(boxWidth("日本語を勉強しています日本語を勉強")).toBe(260);
		expect(boxWidth("abcdefgh")).toBe(8 * 16 + 26);
	});
});
