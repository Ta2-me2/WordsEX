import { computed, effect, signal } from "@preact/signals";
import { extensionSettings, onSettingsChange } from "../../adapters/settings";
import { createCollection, type SavedWord } from "../../core/collection";
import { dictKey } from "../../core/dictionary";
import { meaningsLang, textIn } from "../../core/i18n";
import type { Key } from "../../core/keys";
import type { Mode } from "../../core/navigation";
import { mountOverlay } from "../../core/overlay/mount";
import { mountPowerButton } from "../../core/overlay/power";
import type { SubtitleSource, Track, WordLookup } from "../../core/ports";
import { createPowerState, type PowerStore } from "../../core/power-state";
import type { Scene } from "../../core/scene";
import { type OverlayControl, startSession } from "../../core/session";
import {
	loadSubtitleStyle,
	SUBTITLE_STYLE_KEY,
} from "../../core/subtitle-style";
import type { PackState } from "../../core/translate-runner";
import type { CueTranslation, Display } from "../../core/translation";
import {
	CUES,
	FILM_MS,
	LOOP_MS,
	meaningsIn,
	sampleAnswer,
	sampleReply,
	wordIn,
} from "./lines";
import { createDemoPlayer } from "./player";

// Настоящие субтитры расширения на учебном ролике (этап 37, DECISIONS п. 315). Учебное — только то,
// что вокруг: плеер, дорожка, словарь, ответы ИИ и коллекция в памяти. В библиотеку, Words и дневник
// ничего не попадает, запросов нет, режим просмотра на сайтах не меняется. Вид субтитров — настоящий.

const TRACK: Track = {
	videoKey: "welcome:demo",
	trackKey: "welcome:demo:en.human",
	cues: CUES,
};

/** Пауза перед ответом-заготовкой: компаньон успевает «подумать». */
const THINK_MS = 700;

/** Своё в тени субтитров и плашек: показ жеста и место вспышки «+5 с». */
const OVERLAY_CSS = `
.w[data-demo] { background: rgba(37, 99, 235, 0.62); }
.ru[data-demo] { filter: none; }
.cue[data-demo] { outline: 1px dashed rgba(255, 255, 255, 0.7); }
`;
const CONTROLS_CSS = ".flash { inset: auto auto 84px 24px; transform: none; }";

const addStyle = (host: Element | null, css: string) => {
	const style = document.createElement("style");
	style.textContent = css;
	host?.shadowRoot?.append(style);
};

export function createStage(
	film: HTMLElement,
	options: {
		/** Брать ли сейчас клавиши: решает задание. */
		acceptKey(): boolean;
	},
) {
	const player = createDemoPlayer(FILM_MS, LOOP_MS);
	const say = computed(() => textIn(meaningsLang.value));

	// Режим — свой: общий для сайтов не трогаем. Шаг ставит его тихо, без вспышки.
	let push: (value: unknown) => void = () => {};
	const store: PowerStore = {
		load: async () => undefined,
		save: async () => {},
		onChange(cb) {
			push = cb;
		},
	};
	const videoId = signal("welcome-0");
	const tab = createPowerState({ store, session: null, videoId });
	let steps = 0;
	let at = Date.now();

	const lookup: WordLookup = {
		async lookupWords(words) {
			const english = textIn("en");
			return Object.fromEntries(
				words.map((word) => {
					const gloss = wordIn(english, word);
					return [
						word,
						gloss
							? [
									{
										lemma: dictKey(word),
										pos: [],
										senses: [{ pos: "", gloss, ru: [] }],
									},
								]
							: [],
					];
				}),
			);
		},
	};
	let saved: SavedWord[] = [];
	const collection = createCollection({
		lookup,
		store: {
			savedWords: async () => saved,
			addWord: async (row) => {
				saved = [row, ...saved];
			},
			deleteWord: async (id) => {
				saved = saved.filter((word) => word.id !== id);
			},
			refineWord: async () => {},
			wordReady: async () => {},
		},
	});
	const answered = signal(0);
	const answer = async (text: string, onText?: (delta: string) => void) => {
		await new Promise((done) => setTimeout(done, THINK_MS));
		onText?.(text);
		return { kind: "text", text, cached: false } as const;
	};
	const scene: Scene = {
		asks: () => false,
		meaning: async () => ({ kind: "needs-key" }),
		explain: (req, _signal, onText) =>
			answer(sampleAnswer(say.peek(), req.term ?? ""), onText),
		async chat(_req, _signal, onText) {
			const done = await answer(sampleReply(say.peek()), onText);
			answered.value++;
			return done;
		},
	};

	const translations = computed(
		(): ReadonlyMap<string, CueTranslation> =>
			new Map(
				[...meaningsIn(say.value)].map(([id, ru]) => [id, { ru, idioms: [] }]),
			),
	);
	const status = signal<PackState>({ kind: "ready" });
	const look = loadSubtitleStyle(extensionSettings(), (cb) =>
		onSettingsChange([SUBTITLE_STYLE_KEY], cb),
	);
	const overlay = mountOverlay(film, {
		nativeCss: "",
		look,
		translation: {
			control: { translations, status },
			mode: tab.mode,
			display: signal<Display>("blur"),
		},
		words: {
			lookup,
			// Нет в списке — человек выделил свои слова: показываем перевод всей фразы.
			fallback: async (word) =>
				wordIn(say.peek(), word) ??
				translations.peek().get(shownId ?? "")?.ru ??
				null,
			scene,
			collection,
		},
	});
	const root = document.getElementById("words-ex-overlay")?.shadowRoot;
	addStyle(document.getElementById("words-ex-overlay"), OVERLAY_CSS);

	let shownId: string | null = null;
	let shown: "cue" | "hint" | null = null;
	const watched: OverlayControl = {
		...overlay,
		show(cue, times, raw) {
			shown = "cue";
			shownId = cue.id;
			overlay.show(cue, times, raw);
		},
		showHint(asked, live, turn) {
			shown = "hint";
			shownId = asked.cue.id;
			overlay.showHint(asked, live, turn);
		},
		hide() {
			shown = null;
			shownId = null;
			overlay.hide();
		},
	};
	const { button, skip } = mountPowerButton(film, tab, undefined, "80px", true);
	addStyle(document.getElementById("words-ex-controls"), CONTROLS_CSS);

	let sent = false;
	let track: Parameters<SubtitleSource["onTrack"]>[0] = () => {};
	const session = startSession({
		player,
		overlay: watched,
		tab,
		label: "знакомство",
		source: {
			onTrack(cb) {
				track = cb;
			},
			onReset() {},
			setActive(on) {
				if (!on || sent) return;
				sent = true;
				track(TRACK, "welcome");
			},
		},
		onSkip: skip,
		acceptKey: options.acceptKey,
	});

	const find = <T extends HTMLElement>(query: string): T | null =>
		root?.querySelector<T>(query) ?? null;
	const cue = () => find(".cue:not([data-ghost])");
	/** Середина элемента — точка для события мыши. */
	const centre = (el: Element) => {
		const box = el.getBoundingClientRect();
		return {
			clientX: box.left + box.width / 2,
			clientY: box.top + box.height / 2,
			composed: true,
		};
	};

	return {
		player,
		tab,
		button,
		look,
		collection,
		/** Сколько ответов в чате уже пришло. */
		answered,
		press: (key: Key) => session.press(key),
		/** Что на экране: фраза, подсказка по ↑ или ничего. */
		shown: () => shown,
		find,
		cue,
		words: () => [
			...(cue()?.querySelectorAll<HTMLElement>(".lines .w[data-i]") ?? []),
		],
		word: (i: number) =>
			find(`.cue:not([data-ghost]) .lines .w[data-i="${i}"]`),
		setMode(mode: Mode | "off") {
			steps++;
			// Новое «видео» — выбор клавишей E прошлого шага снимается.
			videoId.value = `welcome-${steps}`;
			at = Math.max(Date.now(), at + 60_000);
			push({
				on: mode !== "off",
				mode: mode === "off" ? tab.mode.peek() : mode,
				at,
			});
		},
		/** Низ плеера занят панелью. */
		setControls: overlay.setControls,
		/** Клик по слову за человека: вернуть пример ответа, если окошко закрылось. */
		openWord(i: number) {
			const el = this.word(i);
			if (!el) return;
			const at = { ...centre(el), bubbles: true, button: 0 };
			el.dispatchEvent(new PointerEvent("pointerenter", centre(el)));
			el.dispatchEvent(new PointerEvent("pointerdown", at));
			el.dispatchEvent(new PointerEvent("pointerup", at));
		},
		openMenu() {
			const el = cue();
			el?.dispatchEvent(
				new MouseEvent("contextmenu", {
					...centre(el),
					bubbles: true,
					cancelable: true,
				}),
			);
		},
		/** Закрыть окошко слова, чат и меню: шаг сменился. */
		closeAll() {
			document.body.dispatchEvent(
				new PointerEvent("pointerdown", { bubbles: true }),
			);
			const input = find("[data-testid=chat-input]");
			input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
			cue()?.dispatchEvent(new PointerEvent("pointercancel"));
			for (const el of this.words())
				el.dispatchEvent(new PointerEvent("pointerleave"));
		},
		onStyle: (cb: () => void) =>
			effect(() => {
				look.style.value;
				cb();
			}),
	};
}

export type Stage = ReturnType<typeof createStage>;
