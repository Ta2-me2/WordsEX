// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { describe, expect, it, vi } from "vitest";
import type { Cue } from "../../src/core/cues";
import { meaningsLang, uiLang } from "../../src/core/i18n";
import { createPopup, type PopupWords } from "../../src/core/overlay/popup";
import type { SceneContext } from "../../src/core/session";

const tick = () => new Promise((done) => setTimeout(done));
const CUE: Cue = { id: "1", startMs: 0, endMs: 2000, text: "Was ist das?" };

function setup(trackKey: string) {
	const lookupWords = vi.fn(async (list: readonly string[]) =>
		Object.fromEntries(
			list.map((w) => [
				w,
				[
					{
						lemma: w.toLowerCase(),
						pos: "noun",
						senses: [{ ru: ["перевод"] }],
					},
				],
			]),
		),
	);
	const fallback = vi.fn(async () => "строка");
	const explain = vi.fn(async (_req: unknown) => ({ kind: "needs-key" }));
	const words: PopupWords = {
		lookup: { lookupWords } as unknown as PopupWords["lookup"],
		fallback,
		scene: {
			explain,
			chat: vi.fn(),
			meaning: vi.fn(),
			// Без ключа: «+» на неанглийской дорожке нет (Я4b).
			asks: () => false,
		} as unknown as NonNullable<PopupWords["scene"]>,
		collection: {
			saved: signal([]),
			add: vi.fn(),
			refine: vi.fn(),
			remove: vi.fn(),
			ready: vi.fn(async () => {}),
		} as unknown as NonNullable<PopupWords["collection"]>,
	};
	const shown = signal<Cue | null>(null);
	const context = signal<SceneContext | null>({
		cues: [CUE],
		videoKey: "youtube:abc",
		trackKey,
	});
	const popup = createPopup(shown, context, words, signal([]), () => undefined);
	const cue = document.createElement("div");
	cue.className = "cue";
	const word = document.createElement("span");
	word.className = "w";
	word.dataset.i = "0";
	cue.append(word);
	document.body.append(cue);
	shown.value = CUE;
	return { popup, word, lookupWords, fallback, explain };
}

describe("попап на неанглийской дорожке (Я2a, Я3, Я4b)", () => {
	it("немецкая дорожка без ключа: английский словарь не спрашивается, строка от Chrome de→ru, без «+»", async () => {
		uiLang.value = "en";
		meaningsLang.value = "ru";
		const s = setup("youtube:abc:de.human");
		await tick();
		s.popup.hover.enter(0, s.word);
		await tick();
		expect(s.lookupWords).not.toHaveBeenCalled();
		expect(s.fallback).toHaveBeenCalledWith("Was", { from: "de", to: "ru" });
		expect(s.popup.view.value?.card).toEqual({ kind: "unknown", word: "Was" });
		expect(s.popup.view.value?.fallback).toBe("строка");
		expect(s.popup.view.value).not.toHaveProperty("save");
		// Объяснение — на паре de (Я4b); без ключа — «нужен ключ».
		s.popup.hover.click(0, s.word);
		await tick();
		expect(s.explain.mock.calls[0]?.[0]).toMatchObject({ from: "de" });
		expect(s.popup.view.value?.explain?.state).toBe("needs-key");
	});

	it("значения по-английски — та же строка, но от пары de→en", async () => {
		meaningsLang.value = "en";
		const s = setup("youtube:abc:de.human");
		await tick();
		s.popup.hover.enter(0, s.word);
		await tick();
		expect(s.fallback).toHaveBeenCalledWith("Was", { from: "de", to: "en" });
		expect(s.popup.view.value?.fallback).toBe("строка");
		meaningsLang.value = "ru";
	});

	it("английская дорожка — словарь как раньше", async () => {
		const s = setup("youtube:abc:en.human");
		await tick();
		s.popup.hover.enter(0, s.word);
		await tick();
		expect(s.lookupWords).toHaveBeenCalled();
		expect(s.popup.view.value?.card).toMatchObject({ kind: "words" });
		expect(s.popup.view.value).toHaveProperty("save");
	});
});
