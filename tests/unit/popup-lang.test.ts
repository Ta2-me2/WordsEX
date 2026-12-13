// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { describe, expect, it, vi } from "vitest";
import type { SavedWord } from "../../src/core/collection";
import type { Cue } from "../../src/core/cues";
import type { DictState } from "../../src/core/dict-state";
import { dictProgressText } from "../../src/core/dict-state";
import { meaningsLang, uiLang } from "../../src/core/i18n";
import { createPopup, type PopupWords } from "../../src/core/overlay/popup";
import type { SceneContext } from "../../src/core/session";

const tick = () => new Promise((done) => setTimeout(done));
const CUE: Cue = { id: "1", startMs: 0, endMs: 2000, text: "Was ist das?" };

function setup(
	trackKey: string,
	dict?: Record<string, unknown>,
	saved: readonly SavedWord[] = [],
	cueOf: Cue = CUE,
) {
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
		lookup: { lookupWords, ...dict } as unknown as PopupWords["lookup"],
		fallback,
		scene: {
			explain,
			chat: vi.fn(),
			meaning: vi.fn(),
			// Без ключа: «+» на неанглийской дорожке нет (Я4b).
			asks: () => false,
		} as unknown as NonNullable<PopupWords["scene"]>,
		collection: {
			saved: signal(saved),
			add: vi.fn(),
			refine: vi.fn(),
			remove: vi.fn(),
			ready: vi.fn(async () => {}),
		} as unknown as NonNullable<PopupWords["collection"]>,
	};
	const shown = signal<Cue | null>(null);
	const context = signal<SceneContext | null>({
		cues: [cueOf],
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
	shown.value = cueOf;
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

describe("словарь языка дорожки: загрузка и прогресс (Я6a)", () => {
	function withDict(trackKey: string) {
		const states = new Map<
			string,
			ReturnType<typeof signal<DictState | undefined>>
		>();
		const stateOf = (lang: string) => {
			let one = states.get(lang);
			if (!one) {
				one = signal<DictState | undefined>(undefined);
				states.set(lang, one);
			}
			return one;
		};
		const ensureDict = vi.fn(async (lang: string): Promise<DictState> => {
			const loading: DictState = { state: "loading", done: 0 };
			stateOf(lang).value = loading;
			return loading;
		});
		const s = setup(trackKey, { ensureDict, dictState: stateOf });
		return { ...s, ensureDict, stateOf };
	}

	it("немецкая дорожка: один запрос словаря, прогресс под строкой Chrome", async () => {
		uiLang.value = "en";
		meaningsLang.value = "ru";
		const s = withDict("youtube:abc:de.human");
		await tick();
		expect(s.ensureDict).toHaveBeenCalledTimes(1);
		expect(s.ensureDict).toHaveBeenCalledWith("de");
		s.popup.hover.enter(0, s.word);
		await tick();
		expect(s.popup.view.value?.fallback).toBe("строка");
		expect(s.popup.view.value?.dictProgress).toBe("German dictionary: 0 %");
		s.stateOf("de").value = { state: "loading", done: 0.42 };
		expect(s.popup.view.value?.dictProgress).toBe("German dictionary: 42 %");
		s.stateOf("de").value = { state: "ready" };
		expect(s.popup.view.value).not.toHaveProperty("dictProgress");
		expect(s.ensureDict).toHaveBeenCalledTimes(1);
	});

	it("состояние пропало (фон перезапустился) — просит снова", async () => {
		const s = withDict("youtube:abc:de.human");
		await tick();
		s.stateOf("de").value = undefined;
		await tick();
		expect(s.ensureDict).toHaveBeenCalledTimes(2);
	});

	it("не изучаемый язык (none) — без прогресса и без повторов", async () => {
		const s = withDict("youtube:abc:de.human");
		s.ensureDict.mockImplementation(async (lang: string) => {
			s.stateOf(lang).value = { state: "none" };
			return { state: "none" };
		});
		s.stateOf("de").value = undefined;
		await tick();
		s.popup.hover.enter(0, s.word);
		await tick();
		expect(s.popup.view.value).not.toHaveProperty("dictProgress");
	});

	it("английская дорожка словарь языка не просит", async () => {
		const s = withDict("youtube:abc:en.human");
		await tick();
		expect(s.ensureDict).not.toHaveBeenCalled();
	});

	it("текст прогресса по-русски и без загрузки", () => {
		uiLang.value = "ru";
		expect(dictProgressText("de", { state: "loading", done: 0.999 })).toBe(
			"Словарь (немецкий): 99 %",
		);
		expect(dictProgressText("de", { state: "ready" })).toBeNull();
		expect(dictProgressText("de", undefined)).toBeNull();
		uiLang.value = "en";
	});
});

describe("попап по словарю языка дорожки (Я6b)", () => {
	function ready(trackKey: string) {
		const state = signal<DictState | undefined>({ state: "ready" });
		const ensureDict = vi.fn(
			async (): Promise<DictState> => ({ state: "ready" }),
		);
		const s = setup(trackKey, { ensureDict, dictState: () => state });
		return { ...s, state };
	}

	it("словарь готов: статьи реплики — по языку, карточка из словаря, без Chrome, «+» без ключа", async () => {
		uiLang.value = "en";
		meaningsLang.value = "ru";
		const s = ready("youtube:abc:de.human");
		await tick();
		expect(s.lookupWords).toHaveBeenCalledWith(["Was", "ist", "das"], "de");
		s.popup.hover.enter(0, s.word);
		await tick();
		expect(s.popup.view.value?.card).toEqual({
			kind: "words",
			word: "Was",
			words: ["перевод"],
		});
		expect(s.fallback).not.toHaveBeenCalled();
		expect(s.popup.view.value).not.toHaveProperty("dictProgress");
		// Ключа нет (`asks` — false), а «+» есть: начальную форму дал словарь.
		expect(s.popup.view.value?.save).toEqual({ ids: [] });
	});

	it("словарь догрузился, пока реплика на экране, — статьи запрашиваются заново, уже по нему", async () => {
		const s = ready("youtube:abc:de.human");
		s.state.value = { state: "loading", done: 0.5 };
		await tick();
		s.lookupWords.mockClear();
		s.popup.hover.enter(0, s.word);
		await tick();
		expect(s.popup.view.value?.card).toEqual({ kind: "unknown", word: "Was" });
		expect(s.popup.view.value?.dictProgress).toBe("German dictionary: 50 %");
		s.state.value = { state: "ready" };
		await tick();
		expect(s.lookupWords).toHaveBeenCalledWith(["Was", "ist", "das"], "de");
		expect(s.popup.view.value?.card).toMatchObject({ kind: "words" });
	});

	it("значения по-французски — строка переводчика по паре de→fr", async () => {
		meaningsLang.value = "fr";
		const s = ready("youtube:abc:de.human");
		await tick();
		s.popup.hover.enter(0, s.word);
		await tick();
		expect(s.popup.view.value?.card).toEqual({ kind: "unknown", word: "Was" });
		expect(s.fallback).toHaveBeenCalledWith("Was", { from: "de", to: "fr" });
		expect(s.popup.view.value?.fallback).toBe("строка");
		meaningsLang.value = "ru";
	});

	it("английская дорожка — английский словарь без языка", async () => {
		const s = ready("youtube:abc:en.human");
		await tick();
		expect(s.lookupWords).toHaveBeenCalledWith(["Was", "ist", "das"]);
	});
});

describe("сохранённые слова — языка дорожки (Я8a)", () => {
	// «Was» — немецкое слово, «das» — английское: у обоих лемма из словаря-заглушки.
	const SAVED: SavedWord[] = [
		{ id: "de-was", lemmas: ["was"], learning: "de" },
		{ id: "en-das", lemmas: ["das"] },
	];
	const open = (trackKey: string) =>
		setup(
			trackKey,
			{
				ensureDict: vi.fn(async (): Promise<DictState> => ({ state: "ready" })),
				dictState: () => signal<DictState | undefined>({ state: "ready" }),
			},
			SAVED,
		);

	it("немецкая дорожка: горит и отмечено ✓ только немецкое", async () => {
		meaningsLang.value = "ru";
		const s = open("youtube:abc:de.human");
		await tick();
		expect([...s.popup.marked.value]).toEqual([0]);
		s.popup.hover.enter(0, s.word);
		await tick();
		expect(s.popup.view.value?.save).toEqual({ ids: ["de-was"] });
	});

	it("английская дорожка: немецкое «was» не горит и ✓ его не отменит", async () => {
		meaningsLang.value = "ru";
		const s = open("youtube:abc:en.human");
		await tick();
		expect([...s.popup.marked.value]).toEqual([2]);
		s.popup.hover.enter(0, s.word);
		await tick();
		expect(s.popup.view.value?.save).toEqual({ ids: [] });
	});
});

describe("японская и китайская дорожки со словарём (Я9a, Я9b)", () => {
	const at = (text: string): Cue => ({
		id: "1",
		startMs: 0,
		endMs: 2000,
		text,
	});

	it.each([
		["youtube:abc:ja.human", "日本語を勉強しています。", 2, "勉強", "ja"],
		[
			"youtube:abc:ja.asr",
			"コーヒー\u200bを\u200b飲みました",
			2,
			"飲みました",
			"ja",
		],
		["youtube:abc:zh-Hans.human", "我今天去学校学习中文。", 4, "学习", "zh"],
	])(
		"%s: слово %i — из словаря языка, без Chrome, «+» без ключа",
		async (key, text, i, word, lang) => {
			uiLang.value = "en";
			meaningsLang.value = "ru";
			const ready = signal<DictState | undefined>({ state: "ready" });
			const ensureDict = vi.fn(
				async (): Promise<DictState> => ({ state: "ready" }),
			);
			const s = setup(
				key,
				{ ensureDict, dictState: () => ready },
				[],
				at(text),
			);
			s.word.dataset.i = String(i);
			await tick();
			expect(s.lookupWords).toHaveBeenCalledWith(
				expect.arrayContaining([word]),
				lang,
			);
			s.popup.hover.enter(i, s.word);
			await tick();
			expect(s.fallback).not.toHaveBeenCalled();
			expect(s.popup.view.value?.card).toMatchObject({
				kind: "words",
				word,
				words: ["перевод"],
			});
			expect(s.popup.view.value).not.toHaveProperty("dictProgress");
			expect(s.popup.view.value?.save).toEqual({ ids: [] });
		},
	);

	it("словарь ещё грузится — строка Chrome и прогресс японского словаря", async () => {
		uiLang.value = "en";
		meaningsLang.value = "ru";
		const loading = signal<DictState | undefined>({
			state: "loading",
			done: 0.3,
		});
		const ensureDict = vi.fn(
			async (): Promise<DictState> => ({ state: "loading", done: 0.3 }),
		);
		const s = setup(
			"youtube:abc:ja.human",
			{ ensureDict, dictState: () => loading },
			[],
			at("日本語を勉強しています。"),
		);
		s.word.dataset.i = "2";
		await tick();
		s.popup.hover.enter(2, s.word);
		await tick();
		expect(s.fallback).toHaveBeenCalledWith("勉強", { from: "ja", to: "ru" });
		expect(s.popup.view.value?.dictProgress).toBe("Japanese dictionary: 30 %");
	});
});
