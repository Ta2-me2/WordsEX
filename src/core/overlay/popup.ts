import {
	batch,
	computed,
	effect,
	type ReadonlySignal,
	signal,
} from "@preact/signals";
import {
	type Collection,
	firstMeaning,
	knownFor,
	savedFor,
	savedOfLang,
	savedTokens,
	termLemmas,
} from "../collection";
import { type Cue, tokenize } from "../cues";
import { type DictState, dictProgressText } from "../dict-state";
import { type DictEntry, dictKey } from "../dictionary";
import { meaningsLang } from "../i18n";
import { idiomAt, idiomSpan, idiomText } from "../idioms";
import { type KnownWord, knownOfLang, litWords } from "../known";
import {
	type LangCode,
	type LangPair,
	langOfTrackKey,
	pairKey,
} from "../languages";
import type { WordLookup } from "../ports";
import type { Scene } from "../scene";
import type { SceneContext } from "../session";
import {
	type ChatRequest,
	EXPLAIN_CONTEXT,
	type Idiom,
	LOOKUP_CONTEXT,
	neighborsOf,
	type SceneRequest,
} from "../translation";
import { wordCard } from "../word-card";
import { aimsAt, type Point } from "./aim";
import type { WordHover } from "./Overlay";
import type { ChatLine, ChatView, ExplainView, PopupView } from "./WordPopup";

/** Попап слова (F5): словарь фона, перевод слова без статьи и объяснение реплики. */
export interface PopupWords {
	lookup: WordLookup;
	/** Перевод слова без статьи — Chrome по паре «язык дорожки → язык значений» (Я3). */
	fallback?: (word: string, pair: LangPair) => Promise<string | null>;
	/** Объяснение реплики по клику по слову (F13); нет — только словарь. */
	scene?: Scene;
	/** Коллекция слов (F6): подсветка сохранённого, кнопка «+» и ✓. */
	collection?: Pick<
		Collection,
		"saved" | "add" | "refine" | "remove" | "ready"
	>;
	/** Слова из импорта Words (F10): подсветка (кроме выученных, М8) и неактивная ✓ в попапе. */
	known?: ReadonlySignal<readonly KnownWord[]>;
	/** Галочка «Подсветка слов из Words» (26.11.2026): снята — слова из Words не зелёные. */
	knownHighlight?: ReadonlySignal<boolean>;
}

/** Слова одной из фраз плашки: наведение и какие подсвечены. */
export interface PopupRow {
	hover: WordHover;
	lit: ReadonlySignal<ReadonlySet<number>>;
	marked: ReadonlySignal<ReadonlySet<number>>;
	flashed: ReadonlySignal<ReadonlySet<number>>;
}

/** Где лежат слова и попап. */
export interface PopupStage {
	/** Ряд слов: в нём ищутся `.w[data-i]`. */
	row(el: Element): Element | null;
	/** От этой рамки считаются координаты; нет — от окна. */
	frame(el: Element): Element | null;
	pop(el: Element): Element | null;
	/** Попап под словами. */
	below(el: Element): boolean;
}

/** Плашка субтитров. */
const CUE_STAGE: PopupStage = {
	// В подсказке по ↑ (этап 35) две фразы, и у каждой свои номера слов.
	row: (el) => el.closest("[data-cue]") ?? el.closest(".cue"),
	frame: (el) => el.closest(".cue"),
	pop: (el) => el.closest(".cue")?.querySelector(".pop") ?? null,
	below: (el) => el.closest(".cue")?.hasAttribute("data-high") ?? false,
};

// Попап закрывается не сразу: мышь успевает дойти со слова до попапа.
const CLOSE_MS = 150;
/**
 * Попап открыт, мышь целится в него (`aimsAt`), а по пути задела другое слово (на второй строке —
 * слова первой): переключаемся не сразу. Дошла до попапа — переключение отменяется; осталась на
 * слове — попап переезжает к нему. Ведут по словам не к попапу — переезжает сразу.
 */
const SWITCH_MS = 250;

/**
 * Попап слова. Статьи всех слов реплики запрашиваются у фона, как только она показана: к
 * наведению они уже в памяти, и попап рисуется сразу (≤ 100 мс, этап 14). Не успели —
 * попап ждёт тот же ответ.
 *
 * Наведение — только словарь. Клик по слову — объяснение реплики (F13), потоком под переводами.
 * Его не отменяем, даже если попап закрыли: оплачено — пусть ляжет в кэш.
 */
export function createPopup(
	shown: ReadonlySignal<Cue | null>,
	context: ReadonlySignal<SceneContext | null>,
	words: PopupWords,
	idioms: ReadonlySignal<readonly Idiom[]>,
	ruOf: (id: string) => string | undefined,
	stage: PopupStage = CUE_STAGE,
	/** Навели на слово другой фразы подсказки (этап 35): `shown` — теперь она. */
	pick?: (cue: Cue) => void,
) {
	/** Слово не той фразы, с которой попап работает сейчас. */
	const isOther = (cue: Cue | undefined): cue is Cue =>
		cue !== undefined && cue.id !== shown.peek()?.id;
	const hovered = signal<{ i: number; left: number; top: number } | null>(null);
	const articles = signal<Record<string, DictEntry[]> | null>(null);
	// Строки переводчика для слов без статьи — на всю вкладку: имена повторяются. Ключ — пара и слово.
	const fallbacks = signal(new Map<string, string | null>());
	// Объяснения по реплике и слову клика; раскрыто — пока попап открыт на том же слове.
	const explanations = signal(new Map<string, ExplainView>());
	const expanded = signal(false);
	// Мини-чат (27d) по реплике и слову клика: история — на вкладку; открыт — попап закреплён.
	const chats = signal(new Map<string, ChatLine[]>());
	const chatting = signal<string | null>(null);
	// Свернули объяснение или ушла реплика — чат закрывается (история остаётся).
	effect(() => {
		if (!expanded.value) chatting.value = null;
	});
	// Протяжка (этап 16): от слова нажатия до слова под мышью; выделение — после отпускания.
	const dragging = signal<{ from: number; to: number } | null>(null);
	const selected = signal<{
		from: number;
		to: number;
		left: number;
		top: number;
	} | null>(null);
	// Только что сохранённые слова реплики: горят вспышкой, а не просто меняют цвет.
	const flashed = signal<ReadonlySet<number>>(NO_TOKENS);
	// Статьи словосочетаний — по фразе на вкладку; `null` — ещё ищется.
	const phrases = signal(new Map<string, DictEntry[] | null>());
	// Дорожка не на английском (Я2a): английский словарь тут обманет (немецкое «was» — не «был»).
	// Словарь её языка готов (Я6b) — попап как у английского, по нему: начальная форма с родом,
	// переводы, «+» без ключа. Пока он грузится или его нет (язык не изучается) — строка от Chrome
	// по паре (Я3), «+» — только с облачным: начальную форму без словаря даёт ИИ (Я4b).
	const foreign = computed((): LangCode | null => {
		const lang = langOfTrackKey(context.value?.trackKey);
		return lang && lang !== "en" ? lang : null;
	});
	const foreignSaves = computed(() => {
		const lang = foreign.value;
		return Boolean(lang && words.scene?.asks(lang));
	});
	// Словарь языка дорожки (Я6): первый попап на языке просит фон его загрузить. Состояние пропало
	// (фон перезапустился посреди загрузки) — просит снова.
	const dictState = computed((): DictState | undefined => {
		const lang = foreign.value;
		return lang ? words.lookup.dictState?.(lang).value : undefined;
	});
	const asking = new Set<LangCode>();
	effect(() => {
		const lang = foreign.value;
		if (!lang || !words.lookup.ensureDict || dictState.value) return;
		if (asking.has(lang)) return;
		asking.add(lang);
		words.lookup
			.ensureDict(lang)
			.catch((error: unknown) =>
				console.warn("[Words EX] словарь языка не запросился", error),
			)
			.finally(() => asking.delete(lang));
	});
	const dictReady = computed(() => dictState.value?.state === "ready");
	// Неанглийская дорожка без готового словаря: попап — строка Chrome.
	const chromeOnly = computed(() => Boolean(foreign.value && !dictReady.value));
	// Язык дорожки для словаря: статьи реплики и словосочетаний.
	const trackLang = (): LangCode => foreign.peek() ?? "en";
	// Статьи словосочетаний — по языку и фразе: немецкое и английское «die» — разные.
	const phraseKey = (phrase: string) => `${trackLang()}|${dictKey(phrase)}`;
	const dictProgress = computed(() => {
		const lang = foreign.value;
		return lang ? dictProgressText(lang, dictState.value) : null;
	});
	// Запросы слоя 2 несут язык реплики: по нему пара промптов и ключ кэша.
	const fromOf = () => {
		const lang = foreign.peek();
		return lang ? { from: lang } : {};
	};
	const pairOf = (): LangPair => ({
		from: foreign.peek() ?? "en",
		to: meaningsLang.peek(),
	});
	const fallbackKey = (word: string, pair: LangPair) =>
		`${pairKey(pair)}:${dictKey(word)}`;
	// Строка переводчика: язык значений = язык дорожки (`en → en`, 27h) — спросить некого, «нет в словаре».
	const fallbackOf = (word: string): string | null | undefined => {
		const pair = { from: foreign.value ?? "en", to: meaningsLang.value };
		return pair.from === pair.to
			? null
			: fallbacks.value.get(fallbackKey(word, pair));
	};
	let cueId: string | null = null;
	let closing: ReturnType<typeof setTimeout> | undefined;
	let switching: ReturnType<typeof setTimeout> | undefined;
	// Прежняя точка мыши: откуда она пришла на слово. Граничные события (`pointerenter`) идут
	// раньше `pointermove` того же сдвига, поэтому здесь — точка до него.
	let lastPoint: Point | null = null;
	window.addEventListener(
		"pointermove",
		(e) => {
			lastPoint = { x: e.clientX, y: e.clientY };
		},
		{ capture: true, passive: true },
	);

	effect(() => {
		const cue = shown.value;
		if (cue?.id === cueId) return;
		cueId = cue?.id ?? null;
		clearTimeout(switching);
		hovered.value = null;
		dragging.value = null;
		selected.value = null;
		articles.value = null;
		expanded.value = false;
		flashed.value = NO_TOKENS;
		if (cue) fetchArticles(cue);
	});
	// Словарь языка догрузился, пока реплика на экране, — статьи заново, уже по нему.
	effect(() => {
		if (!dictReady.value) return;
		const cue = shown.peek();
		if (cue) fetchArticles(cue);
	});

	/** Статьи всех слов реплики — к наведению они уже в памяти. */
	function fetchArticles(cue: Cue) {
		if (chromeOnly.peek()) {
			articles.value = {};
			return;
		}
		const id = cue.id;
		articlesOf(cue).then((found) => {
			if (cueId === id) articles.value = found;
		});
	}
	function articlesOf(cue: Cue): Promise<Record<string, DictEntry[]>> {
		const lang = foreign.peek();
		return words.lookup
			.lookupWords(
				tokenize(cue.text).map((token) => token.text),
				...(lang ? [lang] : []),
			)
			.catch((error: unknown) => {
				console.warn("[Words EX] словарь не ответил", error);
				return {};
			});
	}

	const saveOf = (lemmas: string[]) => {
		const saved = words.collection?.saved.value;
		return context.value?.videoKey && saved
			? {
					// Сохранённые — языка дорожки (Я8a).
					ids: savedFor(lemmas, savedOfLang(saved, trackLang())),
					...(knownFor(
						lemmas,
						knownOfLang(words.known?.value ?? [], trackLang()),
					) && { known: true }),
				}
			: undefined;
	};
	const explainOf = (id: string) => ({
		explain: explanations.value.get(id) ?? EMPTY,
		...(chats.value.has(id) || chatting.value === id
			? {
					chat: {
						open: chatting.value === id,
						turns: chats.value.get(id) ?? [],
					} satisfies ChatView,
				}
			: {}),
	});
	// Неанглийская дорожка: строка переводчика, объяснение по клику, «+» — с облачным (Я4b).
	const foreignView = (
		at: Pick<PopupView, "left" | "top" | "phrase">,
		cue: Cue,
		word: string,
	): PopupView => {
		const save = foreignSaves.value ? saveOf([dictKey(word)]) : undefined;
		return {
			...at,
			card: { kind: "unknown", word },
			fallback: fallbackOf(word),
			...(dictProgress.value && { dictProgress: dictProgress.value }),
			...(expanded.value ? explainOf(explainId(cue, word)) : {}),
			...(save && { save }),
		};
	};
	const view = computed((): PopupView | null => {
		const hover = hovered.value;
		const cue = shown.value;
		const sel = selected.value;
		if (sel && cue) {
			// Выделенное мышью словосочетание (F5): словарь, нет статьи — Chrome. Идиом тут нет.
			const phrase = phraseOf(cue, sel.from, sel.to);
			if (chromeOnly.value)
				return foreignView(
					{ left: sel.left, top: sel.top, phrase: true },
					cue,
					phrase,
				);
			const found = phrases.value.get(phraseKey(phrase));
			const explain = expanded.value ? explainOf(explainId(cue, phrase)) : {};
			const at = { left: sel.left, top: sel.top, phrase: true };
			if (!found)
				return {
					...at,
					card: { kind: "loading", word: phrase },
					...explain,
				};
			const card = wordCard(phrase, found, meaningsLang.value, trackLang());
			const save = saveOf(termLemmas(phrase, found));
			return {
				...at,
				card,
				...(card.kind === "unknown" && { fallback: fallbackOf(phrase) }),
				...explain,
				...(save && { save }),
			};
		}
		if (!hover || !cue) return null;
		const token = tokenize(cue.text)[hover.i];
		if (!token) return null;
		if (chromeOnly.value)
			return foreignView({ left: hover.left, top: hover.top }, cue, token.text);
		const hit = idiomAt(idioms.value, hover.i);
		const idiom = hit && {
			text: idiomText(cue.text, hit.idiom),
			meaning: hit.idiom.meaning,
		};
		const found = articles.value;
		const explain = expanded.value ? explainOf(explainId(cue, token.text)) : {};
		if (!found)
			return {
				left: hover.left,
				top: hover.top,
				card: { kind: "loading", word: token.text },
				...(idiom && { idiom }),
				...explain,
			};
		const card = wordCard(
			token.text,
			found[token.text] ?? [],
			meaningsLang.value,
			trackLang(),
		);
		// Артикль (`note`) в слова не берём; выражение — по статье всего выражения.
		const save =
			card.kind === "note"
				? undefined
				: idiom
					? saveOf(
							termLemmas(
								idiom.text,
								phrases.value.get(phraseKey(idiom.text)) ?? [],
							),
						)
					: saveOf(termLemmas(token.text, found[token.text] ?? []));
		return {
			left: hover.left,
			top: hover.top,
			card,
			...(card.kind === "unknown" && { fallback: fallbackOf(token.text) }),
			...(idiom && { idiom }),
			...explain,
			...(save && { save }),
		};
	});

	// Слова выражения под мышью подсвечены вместе (этап 16).
	const lit = computed((): ReadonlySet<number> => {
		const range = dragging.value ?? selected.value;
		if (range) {
			const { from, to } = span(range);
			return new Set(Array.from({ length: to - from + 1 }, (_, k) => from + k));
		}
		const hover = hovered.value;
		const hit = hover && idiomAt(idioms.value, hover.i);
		return hit ? new Set(idiomSpan(hit.idiom)) : NO_TOKENS;
	});

	// Сохранённые слова показанной реплики (F2): ждут статьи реплики — по ним леммы токенов.
	const marked = computed(() => marksOf(shown.value, articles.value));
	const marksOf = (
		cue: Cue | null,
		found: Record<string, DictEntry[]> | null,
	): ReadonlySet<number> => {
		// Сохранённые (Я8a) и известные из Words (Я7b) — языка дорожки.
		const saved = savedOfLang(
			words.collection?.saved.value ?? [],
			foreign.value ?? "en",
		);
		const known =
			words.knownHighlight?.value === false
				? []
				: knownOfLang(words.known?.value ?? [], foreign.value ?? "en");
		if (!cue || !found || (!saved.length && !known.length)) return NO_TOKENS;
		return savedTokens(tokenize(cue.text), found, litWords(saved, known));
	};

	// Слова нет в словаре — один запрос переводчику на слово и пару за вкладку.
	const asked = new Set<string>();
	effect(() => {
		const card = view.value?.card;
		const fallback = words.fallback;
		if (card?.kind !== "unknown" || !fallback) return;
		// Запасной перевод слова — Chrome пары (Я3); `en → en` он не переводит (27h).
		const pair = pairOf();
		if (pair.from === pair.to) return;
		const key = fallbackKey(card.word, pair);
		if (asked.has(key)) return;
		asked.add(key);
		const set = (line: string | null) => {
			fallbacks.value = new Map(fallbacks.peek()).set(key, line);
		};
		fallback(card.word, pair).then(set, () => set(null));
	});

	/**
	 * Объяснение реплики с упором на слово клика: уже есть на вкладке — сразу, иначе запрос
	 * с соседями ±3.
	 */
	const explain = (i: number) => {
		const cue = shown.peek();
		explainTerm(cue ? tokenize(cue.text)[i]?.text : undefined);
	};
	const explainTerm = (term: string | undefined) => {
		const scene = words.scene;
		const cue = shown.peek();
		if (!scene || !cue || !term) return;
		expanded.value = true;
		const id = explainId(cue, term);
		const old = explanations.peek().get(id);
		if (old && old.state !== "error") return;
		const set = (next: ExplainView) => {
			explanations.value = new Map(explanations.peek()).set(id, next);
		};
		const ctx = context.peek();
		const req: SceneRequest = {
			cue,
			term,
			...neighborsOf(ctx?.cues ?? [cue], [cue], EXPLAIN_CONTEXT),
			...(ctx?.videoKey && { videoKey: ctx.videoKey }),
			...fromOf(),
		};
		let text = "";
		set({ state: "streaming", text });
		const started = performance.now();
		scene
			.explain(req, undefined, (delta) => {
				text += delta;
				set({ state: "streaming", text });
			})
			.then(
				(answer) => {
					set(
						answer.kind === "text"
							? { state: "ready", text: answer.text }
							: { state: "needs-key", text: "" },
					);
					if (import.meta.env.DEV && answer.kind === "text")
						console.info(
							`[Words EX] объяснение +${Math.round(performance.now() - started)} мс${answer.cached ? " (кэш)" : ""}`,
						);
				},
				(error: unknown) => {
					console.warn("[Words EX] объяснение не пришло", error);
					set({ state: "error", text });
				},
			);
	};

	// Задержка попапа: от наведения до кадра с карточкой (критерий ≤ 100 мс).
	let since = 0;
	if (import.meta.env.DEV)
		effect(() => {
			const current = view.value;
			if (!since || !current || current.card.kind === "loading") return;
			const start = since;
			since = 0;
			requestAnimationFrame(() =>
				console.info(
					`[Words EX] попап +${Math.round(performance.now() - start)} мс`,
				),
			);
		});

	/** Слово или словосочетание, по которому открыт попап. */
	const currentTerm = (): string | undefined => {
		const cue = shown.peek();
		if (!cue) return undefined;
		const sel = selected.peek();
		if (sel) return phraseOf(cue, sel.from, sel.to);
		const at = hovered.peek();
		return at ? tokenize(cue.text)[at.i]?.text : undefined;
	};
	const openChat = () => {
		const cue = shown.peek();
		const term = currentTerm();
		if (!cue || !term || !words.scene) return;
		const id = explainId(cue, term);
		if (explanations.peek().get(id)?.state !== "ready") return;
		chatting.value = id;
	};
	const closeChat = () => {
		chatting.value = null;
	};
	/** Вопрос ученика (27d): к объяснению и прежнему разговору, ответ потоком. */
	const ask = (question: string) => {
		const scene = words.scene;
		const cue = shown.peek();
		const term = currentTerm();
		const q = question.trim();
		if (!scene || !cue || !term || !q) return;
		const id = explainId(cue, term);
		const explanation = explanations.peek().get(id);
		const before = chats.peek().get(id) ?? [];
		if (explanation?.state !== "ready" || before.at(-1)?.state === "streaming")
			return;
		const turns: ChatLine[] = [
			...before,
			{ role: "user", text: q, state: "ready" },
		];
		const set = (answer: ChatLine) => {
			chats.value = new Map(chats.peek()).set(id, [...turns, answer]);
		};
		const ctx = context.peek();
		const req: ChatRequest = {
			cue,
			term,
			...neighborsOf(ctx?.cues ?? [cue], [cue], EXPLAIN_CONTEXT),
			...(ctx?.videoKey && { videoKey: ctx.videoKey }),
			...fromOf(),
			turns: [
				{ role: "assistant", text: explanation.text },
				...turns
					.filter((turn) => turn.state === "ready")
					.map(({ role, text }) => ({ role, text })),
			],
		};
		let text = "";
		set({ role: "assistant", text, state: "streaming" });
		scene
			.chat(req, undefined, (delta) => {
				text += delta;
				set({ role: "assistant", text, state: "streaming" });
			})
			.then(
				(answer) =>
					set(
						answer.kind === "text"
							? { role: "assistant", text: answer.text, state: "ready" }
							: { role: "assistant", text: "", state: "needs-key" },
					),
				(error: unknown) => {
					console.warn("[Words EX] ответ в чате не пришёл", error);
					set({ role: "assistant", text, state: "error" });
				},
			);
	};

	const keep = () => {
		clearTimeout(closing);
		clearTimeout(switching);
	};
	const leave = () => {
		// Открыт чат — попап закреплён: мышь могла уйти, пока человек печатает.
		if (chatting.peek()) return;
		clearTimeout(closing);
		clearTimeout(switching);
		closing = setTimeout(() => {
			hovered.value = null;
			selected.value = null;
			expanded.value = false;
		}, CLOSE_MS);
	};
	/**
	 * `at` — где мышь: целится в открытый попап — переключение с задержкой. Клик — без неё. `cue` —
	 * чьё слово, когда фраз две.
	 */
	const enter = (
		i: number,
		el: HTMLElement,
		pressed = false,
		at?: Point,
		cue?: Cue,
	) => {
		keep();
		const drag = dragging.peek();
		const other = isOther(cue);
		if (drag && pressed) {
			// Протяжка — внутри одной фразы.
			if (other) return;
			batch(() => {
				selected.value = null;
				expanded.value = false;
				dragging.value = { ...drag, to: i };
			});
			return;
		}
		if (drag) dragging.value = null; // кнопку отпустили за плашкой
		const sel = selected.peek();
		// Мышь внутри выделения — попап словосочетания остаётся.
		if (sel && !other && i >= sel.from && i <= sel.to) return;
		if (sel) {
			selected.value = null;
			expanded.value = false;
		}
		if (!other && hovered.peek()?.i === i) return;
		const pop = stage.pop(el)?.getBoundingClientRect();
		if (
			hovered.peek() &&
			at &&
			lastPoint &&
			pop &&
			aimsAt(lastPoint, at, pop, stage.below(el))
		) {
			switching = setTimeout(() => {
				if (el.isConnected) show(i, el, cue);
			}, SWITCH_MS);
			return;
		}
		show(i, el, cue);
	};
	const show = (i: number, el: HTMLElement, cue?: Cue) => {
		if (isOther(cue)) pick?.(cue);
		expanded.value = false;
		since = performance.now();
		// Координаты — от плашки (`.cue`): попап лежит в ней. Рамки, а не `offsetTop`: у строчного
		// span он считается от строки, а не от верха слова.
		const word = el.getBoundingClientRect();
		const box = stage.frame(el)?.getBoundingClientRect();
		hovered.value = {
			i,
			left: word.left + word.width / 2 - (box?.left ?? 0),
			top: word.top - (box?.top ?? 0),
		};
	};
	/** Отпустили кнопку после протяжки: слова `from..to` стали выделением, ищем перевод фразы. */
	const select = (from: number, to: number, cueEl: Element) => {
		const cue = shown.peek();
		const first = cueEl.querySelector(`.w[data-i="${from}"]`);
		const last = cueEl.querySelector(`.w[data-i="${to}"]`);
		if (!cue || !first || !last) return;
		keep();
		const a = first.getBoundingClientRect();
		const b = last.getBoundingClientRect();
		const box = stage.frame(cueEl)?.getBoundingClientRect();
		const sameLine = Math.abs(a.top - b.top) < 1;
		const center = sameLine ? (a.left + b.right) / 2 : a.left + a.width / 2;
		batch(() => {
			hovered.value = null;
			expanded.value = false;
			selected.value = {
				from,
				to,
				left: center - (box?.left ?? 0),
				top: Math.min(a.top, b.top) - (box?.top ?? 0),
			};
		});
		findPhrase(phraseOf(cue, from, to));
	};

	// Статья словосочетания или выражения: один запрос на фразу за вкладку.
	function findPhrase(phrase: string) {
		const key = phraseKey(phrase);
		if (phrases.peek().has(key)) return;
		const set = (found: DictEntry[] | null) => {
			phrases.value = new Map(phrases.peek()).set(key, found);
		};
		set(null);
		const lang = foreign.peek();
		words.lookup.lookupWords([phrase], ...(lang ? [lang] : [])).then(
			(found) => set(found[phrase] ?? []),
			(error: unknown) => {
				console.warn("[Words EX] словарь не ответил", error);
				set([]);
			},
		);
	}

	// Леммы идиомы — из статьи выражения: «pull it off» и «pulled it off» — одно и то же слово.
	effect(() => {
		const text = view.value?.idiom?.text;
		if (text) findPhrase(text);
	});

	// Что сохранит «+»: выражение, словосочетание или слово.
	const target = () => {
		const now = view.peek();
		const cue = shown.peek();
		if (!now?.save || !cue) return null;
		const sel = selected.peek();
		const term =
			now.idiom?.text ??
			(sel ? phraseOf(cue, sel.from, sel.to) : now.card.word);
		const entries =
			phrases.peek().get(phraseKey(term)) ?? articles.peek()?.[term];
		return {
			term,
			meaning: firstMeaning(now.card, now.fallback, now.idiom?.meaning),
			lemma: termLemmas(term, entries ?? [])[0] ?? dictKey(term),
			idiom: Boolean(now.idiom),
		};
	};
	// Сохраняем сразу, по словарю; начальную форму и её значение в сцене LLM уточняет потом, в
	// попапе этого не видно. Двойной клик — одно слово.
	let saving = false;
	const add = () => {
		const what = target();
		const cue = shown.peek();
		const ctx = context.peek();
		const collection = words.collection;
		if (saving || !what || !cue || !ctx?.videoKey || !collection) return;
		const { term, meaning, lemma, idiom } = what;
		const { videoKey } = ctx;
		const exampleTranslation = ruOf(cue.id);
		const learning = langOfTrackKey(ctx.trackKey) ?? "en";
		const before = marked.peek();
		saving = true;
		collection
			.add({
				videoKey,
				cue,
				term,
				meaning,
				...(exampleTranslation && { exampleTranslation }),
				learning,
			})
			.then(
				async (id) => {
					saving = false;
					flashed.value = new Set(
						[...marked.peek()].filter((n) => !before.has(n)),
					);
					try {
						// Значение выражения уже пришло с идиомой от LLM: второй запрос не нужен.
						if (idiom || !words.scene) return;
						const answer = await words.scene.meaning(
							{
								cue,
								term,
								...neighborsOf(ctx.cues, [cue], LOOKUP_CONTEXT),
								videoKey,
								...(learning !== "en" && { from: learning }),
							},
							lemma,
						);
						if (answer.kind === "word")
							await collection.refine(id, { term, meaning }, answer, learning);
					} finally {
						// Значение уточнено (или уточнять нечего, или не вышло): слово уходит в Words (М4).
						collection
							.ready(id)
							.catch((error: unknown) =>
								console.warn("[Words EX] слово не поставлено в очередь", error),
							);
					}
				},
				(error: unknown) => {
					saving = false;
					console.warn("[Words EX] слово не сохранилось", error);
				},
			)
			.catch((error: unknown) =>
				console.warn("[Words EX] значение в сцене не пришло", error),
			);
	};
	const remove = (ids: string[]) => {
		flashed.value = NO_TOKENS;
		words.collection
			?.remove(ids)
			.catch((error: unknown) =>
				console.warn("[Words EX] слово не убралось", error),
			);
	};
	const popup = {
		view,
		lit,
		marked,
		flashed,
		hover: {
			enter,
			down(i: number) {
				// Прежнее выделение остаётся: клик внутри него — объяснение, протяжка уберёт его в `enter`.
				dragging.value = { from: i, to: i };
			},
			click(i: number, el: HTMLElement) {
				const drag = dragging.peek();
				dragging.value = null;
				if (drag && drag.from !== i) {
					const { from, to } = span({ from: drag.from, to: i });
					const row = stage.row(el);
					if (row) select(from, to, row);
					return;
				}
				const sel = selected.peek();
				const cue = shown.peek();
				// Объяснение уже открыто кликом по этому слову или выделению — второй клик его
				// сворачивает: остаётся перевод (27c).
				if (sel && cue && i >= sel.from && i <= sel.to) {
					if (expanded.peek()) expanded.value = false;
					else explainTerm(phraseOf(cue, sel.from, sel.to));
					return;
				}
				if (!sel && expanded.peek() && hovered.peek()?.i === i) {
					expanded.value = false;
					return;
				}
				selected.value = null;
				enter(i, el);
				explain(i);
			},
			cancel() {
				batch(() => {
					dragging.value = null;
					hovered.value = null;
					selected.value = null;
					expanded.value = false;
				});
			},
			up(cueEl: HTMLElement) {
				const drag = dragging.peek();
				dragging.value = null;
				if (drag && drag.from !== drag.to) {
					const { from, to } = span(drag);
					const id = shown.peek()?.id;
					const rows = [...cueEl.querySelectorAll<HTMLElement>("[data-cue]")];
					select(from, to, rows.find((el) => el.dataset.cue === id) ?? cueEl);
				}
			},
			leave,
		},
		on: { keep, leave, add, remove, openChat, ask, closeChat },
		/** Чат открыт: попап закреплён, видео держим на паузе. */
		holding: computed(() => chatting.value !== null),
	};
	/** Одна из фраз плашки: слово под мышью переводит попап к ней, подсветка — только её. */
	const row = (cue: Cue): PopupRow => {
		const { hover } = popup;
		const found = signal<Record<string, DictEntry[]> | null>(null);
		if (!chromeOnly.peek())
			articlesOf(cue).then((own) => {
				found.value = own;
			});
		const only = (tokens: ReadonlySignal<ReadonlySet<number>>) =>
			computed(() => (shown.value?.id === cue.id ? tokens.value : NO_TOKENS));
		return {
			lit: only(lit),
			marked: computed(() => marksOf(cue, found.value)),
			flashed: only(flashed),
			hover: {
				...hover,
				enter: (i, el, pressed, at) => enter(i, el, pressed, at, cue),
				down(i) {
					if (isOther(cue)) pick?.(cue);
					hover.down(i);
				},
				click(i, el) {
					// Нажали на одной фразе, отпустили на другой — ничего не выделяем.
					if (isOther(cue)) dragging.value = null;
					else hover.click(i, el);
				},
			},
		};
	};
	return { ...popup, row };
}

const span = (s: { from: number; to: number }) => ({
	from: Math.min(s.from, s.to),
	to: Math.max(s.from, s.to),
});

/** Слова реплики `from..to` через пробел: выделенное словосочетание. */
const phraseOf = (cue: Cue, from: number, to: number) =>
	tokenize(cue.text)
		.slice(from, to + 1)
		.map((token) => token.text)
		.join(" ");

// Одно слово в разных формах регистра — одно объяснение, как и в кэше.
const explainId = (cue: Cue, word: string) => `${cue.id}|${dictKey(word)}`;

// Объяснение запрошено, кусков ещё нет.
const EMPTY: ExplainView = { state: "streaming", text: "" };

export const NO_IDIOMS: readonly Idiom[] = [];
const NO_TOKENS: ReadonlySet<number> = new Set();
