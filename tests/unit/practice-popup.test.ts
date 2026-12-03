// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AsrWord } from "../../src/core/asr";
import type { SavedWord } from "../../src/core/collection";
import type { Cue } from "../../src/core/cues";
import type { Subtitles } from "../../src/core/episode-status";
import type { PopupWords } from "../../src/core/overlay/popup";
import { buildDeck } from "../../src/core/practice/deck";
import type { PracticeRow } from "../../src/core/practice/memory";
import { createPracticeRunner } from "../../src/core/practice/runner";
import { createPracticeSettings } from "../../src/core/practice/settings";
import type { PracticeAi } from "../../src/core/practice/talk";
import { mountPracticePanel } from "../../src/core/practice/ui/mount";
import {
	createPracticePopup,
	popupShift,
} from "../../src/core/practice/ui/popup";
import type { PackState } from "../../src/core/translate-runner";
import type { CueTranslation } from "../../src/core/translation";

const tick = () => new Promise((done) => setTimeout(done));
const cue = (k: number, text: string): Cue => ({
	id: String(k),
	startMs: 5000 + k * 10_000,
	endMs: 7000 + k * 10_000,
	text,
});
const CUES = [cue(0, "Red cats sleep."), cue(1, "Blue dogs run.")];

const opened: (() => void)[] = [];
afterEach(() => {
	for (const close of opened.splice(0)) close();
});

/** Словарь, коллекция и ИИ вкладки: одни на все входы в игру. */
function tab(scene = true) {
	const add = vi.fn(async () => "id");
	const explain = vi.fn(
		async (
			_req: unknown,
			_signal: unknown,
			onText?: (text: string) => void,
		) => {
			onText?.("Это значит…");
			return { kind: "text" as const, text: "Это значит…", cached: false };
		},
	);
	const words: PopupWords = {
		lookup: {
			lookupWords: async (list: readonly string[]) =>
				Object.fromEntries(
					list.map((word) => [
						word,
						[
							{
								lemma: word.toLowerCase(),
								pos: "noun",
								senses: [{ ru: [`перевод ${word.toLowerCase()}`] }],
							},
						],
					]),
				),
		} as unknown as PopupWords["lookup"],
		collection: {
			saved: signal<readonly SavedWord[]>([]),
			add,
			refine: vi.fn(),
			remove: vi.fn(),
			ready: vi.fn(async () => {}),
		} as unknown as NonNullable<PopupWords["collection"]>,
		...(scene && {
			scene: {
				explain,
				chat: vi.fn(),
				meaning: vi.fn(async () => ({ kind: "needs-key" as const })),
			} as unknown as NonNullable<PopupWords["scene"]>,
		}),
	};
	const translation = {
		status: signal<PackState>({ kind: "ready" }),
		translations: signal<ReadonlyMap<string, CueTranslation>>(
			new Map([["0", { ru: "Рыжие коты спят.", idioms: [] }]]),
		),
		answer: vi.fn(),
		gesture: vi.fn(),
	};
	return {
		add,
		explain,
		translation,
		popup: createPracticePopup(words, translation),
	};
}

function enter(
	shared: ReturnType<typeof tab>,
	cues = CUES,
	words?: AsrWord[],
	ai?: PracticeAi,
) {
	let now = 0;
	let paused = true;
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
		focus: () => {},
		now: () => {
			at += 2000;
			return at;
		},
	});
	const deck = buildDeck({
		cues,
		...(words && { words }),
		repeats: "play",
		level: "all",
		asr: !!words,
	});
	const blur = signal(false);
	const panel = mountPracticePanel({
		title: "A clip",
		subtitles: signal<Subtitles>({
			kind: "track",
			videoKey: "youtube:a",
			trackKey: "youtube:a:en.human",
			cues: cues.length,
		}),
		asr: !!words,
		deck: () => deck,
		settings: createPracticeSettings(null),
		runner,
		progress: {
			row: signal<PracticeRow | null>(null),
			ready: signal(true),
			best: signal(null),
			begin: () => {},
			setBlur: () => {},
			setMuted: () => {},
			destroy: () => {},
		},
		translation: shared.translation,
		popup: shared.popup,
		...(ai && { ai }),
		blur,
		onStop: () => {},
	});
	opened.push(() => panel.destroy());
	panel.focus();
	runner.begin(deck);
	const shadow = panel.host.shadowRoot as ShadowRoot;
	const word = (i: number) => {
		const el = shadow.querySelector<HTMLElement>(`.w[data-i="${i}"]`);
		if (!el) throw new Error(`нет слова ${i}`);
		return el;
	};
	const fire = async (el: Element, type: string, bubbles = true) => {
		el.dispatchEvent(
			new PointerEvent(type, { bubbles, composed: true, button: 0 }),
		);
		await tick();
	};
	return {
		panel,
		runner,
		shadow,
		word,
		fire,
		get: (id: string) =>
			shadow.querySelector<HTMLElement>(`[data-testid="${id}"]`),
		check: async (index: number, text: string) => {
			const phrase = deck.phrases[index];
			if (!phrase) throw new Error("нет фразы");
			for (const ms of [phrase.fromMs + 10, phrase.toMs + 10]) {
				now = ms;
				runner.frame(ms);
			}
			runner.fill(0, text.split(" "));
			runner.send("check");
			await tick();
		},
		hover: (i: number) => fire(word(i), "pointerenter", false),
		click: async (i: number) => {
			await fire(word(i), "pointerdown");
			await fire(word(i), "pointerup");
		},
	};
}

describe("попап проверенной фразы", () => {
	it("до проверки слов под мышью нет, после — карточка слова", async () => {
		const s = enter(tab());
		await tick();
		expect(s.shadow.querySelector(".w")).toBeNull();
		await s.check(0, "red dogs sleep");
		expect(s.shadow.querySelectorAll(".w")).toHaveLength(3);
		expect(s.get("word-popup")).toBeNull();
		await s.hover(1);
		expect(s.get("word-popup")?.dataset.word).toBe("cats");
		expect(s.get("word-popup")?.textContent).toContain("перевод cats");
		await s.fire(s.word(1), "pointerleave", false);
		await new Promise((done) => setTimeout(done, 200));
		expect(s.get("word-popup")).toBeNull();
	});

	it("«+» — исходная реплика, слово, видео и перевод", async () => {
		const shared = tab();
		const s = enter(shared);
		await s.check(0, "red cats sleep");
		await s.hover(1);
		s.get("word-add")?.click();
		await tick();
		expect(shared.add).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				videoKey: "youtube:a",
				cue: CUES[0],
				term: "cats",
				exampleTranslation: "Рыжие коты спят.",
			}),
		);
	});

	it("вторая часть автосубтитров: номера слов — как в реплике", async () => {
		const words = Array.from({ length: 14 }, (_, i) => ({
			text: `w${i}`,
			startMs: 1000 + i * 300 + (i >= 8 ? 2000 : 0),
			endMs: 1250 + i * 300 + (i >= 8 ? 2000 : 0),
		}));
		const whole: Cue = {
			id: "0-13",
			startMs: 1000,
			endMs: 7200,
			text: words.map(({ text }) => text).join(" "),
		};
		const shared = tab();
		const s = enter(shared, [whole], words);
		await s.check(0, "w0 w1 w2 w3 w4 w5 w6 w7");
		s.runner.send("next");
		await s.check(1, "w8 w9 w10 w11 w12 w13");
		expect(
			[...s.shadow.querySelectorAll<HTMLElement>(".w")].map(
				(el) => el.dataset.i,
			),
		).toEqual(["8", "9", "10", "11", "12", "13"]);
		await s.hover(9);
		expect(s.get("word-popup")?.dataset.word).toBe("w9");
		s.get("word-add")?.click();
		await tick();
		expect(shared.add).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ cue: whole, term: "w9" }),
		);
	});

	it("клик — объяснение с соседями из реплик игры; ✕ — нет", async () => {
		const shared = tab();
		const s = enter(shared);
		await s.check(0, "red dogs sleep");
		const cross = s.word(1).querySelector(".mute");
		if (!cross) throw new Error("нет крестика");
		await s.fire(cross, "pointerdown");
		await s.fire(cross, "pointerup");
		expect(shared.explain).not.toHaveBeenCalled();
		await s.hover(1);
		await s.click(1);
		expect(shared.explain.mock.calls[0]?.[0]).toMatchObject({
			cue: CUES[0],
			term: "cats",
			before: [],
			after: [CUES[1]],
			videoKey: "youtube:a",
		});
	});

	it("Esc закрывает чат, а не игру", async () => {
		const shared = tab();
		const s = enter(shared);
		await s.check(0, "red dogs sleep");
		await s.hover(1);
		await s.click(1);
		shared.popup.on.openChat();
		await tick();
		expect(s.get("chat-input")).not.toBeNull();
		expect(s.panel.escape()).toBe(true);
		await tick();
		expect(s.get("chat-input")).toBeNull();
		expect(s.get("practice-marked")).not.toBeNull();
		expect(s.shadow.activeElement).toBe(s.shadow.querySelector(".root"));
		expect(s.panel.escape()).toBe(false);
	});

	it("открыты оба чата: Esc закрывает сначала попап, потом чат фразы (Д6)", async () => {
		const shared = tab();
		const chat = vi.fn(async () => ({
			kind: "text" as const,
			text: "Ответ",
			cached: false,
		}));
		const s = enter(shared, CUES, undefined, {
			scene: { chat },
			ready: signal(true),
		});
		await s.check(0, "red dogs sleep");
		s.shadow.querySelector(".root")?.dispatchEvent(
			new KeyboardEvent("keydown", {
				key: "ArrowDown",
				altKey: true,
				bubbles: true,
				cancelable: true,
			}),
		);
		await tick();
		await s.hover(1);
		await s.click(1);
		shared.popup.on.openChat();
		await tick();
		const fields = (where: string) =>
			s.shadow.querySelector(`${where} [data-testid="chat-input"]`);
		expect(fields(".pop")).not.toBeNull();
		expect(fields(".talk")).not.toBeNull();
		expect(s.panel.escape()).toBe(true);
		await tick();
		expect(fields(".pop")).toBeNull();
		expect(fields(".talk")).not.toBeNull();
		expect(s.panel.escape()).toBe(true);
		await tick();
		expect(fields(".talk")).toBeNull();
		expect(s.get("practice-marked")).not.toBeNull();
		expect(s.panel.escape()).toBe(false);
	});

	it("«Next» и реклама прячут попап", async () => {
		const shared = tab();
		const s = enter(shared);
		await s.check(0, "red dogs sleep");
		await s.hover(1);
		expect(shared.popup.view.value).not.toBeNull();
		s.runner.setAd(true);
		await tick();
		expect(shared.popup.view.value).toBeNull();
		s.runner.setAd(false);
		await tick();
		await s.hover(1);
		expect(shared.popup.view.value).not.toBeNull();
		s.runner.send("next");
		await tick();
		expect(shared.popup.view.value).toBeNull();
		expect(s.get("word-popup")).toBeNull();
	});

	it("попап один на вкладку: новый вход работает с тем же", async () => {
		const shared = tab();
		const first = enter(shared);
		await first.check(0, "red dogs sleep");
		await first.hover(1);
		first.panel.destroy();
		expect(shared.popup.view.value).toBeNull();
		const second = enter(shared);
		await second.check(0, "red dogs sleep");
		await second.hover(2);
		expect(second.get("word-popup")?.dataset.word).toBe("sleep");
	});

	it("без ключа и без выделения слова-подсказки тоже открываются", async () => {
		const s = enter(tab(false), [cue(0, "Harbor ooh"), cue(1, "Blue dogs")]);
		await s.check(0, "harbor");
		await s.hover(1);
		expect(s.get("word-popup")?.dataset.word).toBe("ooh");
	});
});

describe("popupShift", () => {
	it("середина, левый и правый край", () => {
		expect(popupShift(500, 100, 1000)).toBe(0);
		expect(popupShift(60, 100, 1000)).toBe(48);
		expect(popupShift(950, 100, 1000)).toBe(-58);
		expect(popupShift(108, 100, 1000)).toBe(0);
		expect(popupShift(892, 100, 1000)).toBe(0);
	});
	it("шире окна — виден левый край", () =>
		expect(popupShift(100, 300, 400)).toBe(208));
});
