import {
	batch,
	computed,
	effect,
	type ReadonlySignal,
	signal,
} from "@preact/signals";
import { h, render } from "preact";
import { type RawView, rawView } from "../clean";
import {
	type Collection,
	firstMeaning,
	knownFor,
	type SavedWord,
	savedFor,
	savedTokens,
	termLemmas,
} from "../collection";
import { type Cue, tokenize } from "../cues";
import { type DictEntry, dictKey } from "../dictionary";
import { spokenCount } from "../highlight";
import { meaningsLang } from "../i18n";
import { idiomAt, idiomSpan, idiomText } from "../idioms";
import { type KnownWord, litWords } from "../known";
import type { Mode } from "../navigation";
import type { WordLookup } from "../ports";
import type { Scene } from "../scene";
import type { SceneContext } from "../session";
import type { SubtitleStyleControl } from "../subtitle-style";
import type { TranslationControl } from "../translate-runner";
import {
	type ChatRequest,
	type Display,
	EXPLAIN_CONTEXT,
	type Idiom,
	LOOKUP_CONTEXT,
	neighborsOf,
	type SceneRequest,
	translationView,
} from "../translation";
import { wordCard } from "../word-card";
import { aimsAt, type Point } from "./aim";
import { COMPANION_STYLE } from "./Companion";
import { followFullscreen } from "./fullscreen";
import { Overlay } from "./Overlay";
import { type MenuAt, STYLE_MENU_CSS } from "./StyleMenu";
import type { ChatLine, ChatView, ExplainView, PopupView } from "./WordPopup";

const STYLE = `
:host { position: absolute; inset: 0; pointer-events: none; z-index: 60; }
/* Плашка ловит мышь целиком (С2 п. 2): иначе в щелях между словами наведение мигает.
   Видна панель плеера — плашка над ней (--controls — высота панели от адаптера сайта), иначе
   на своём месте: ползунок и кнопки остаются под мышью.
   Ширина — по тексту, не больше половины плеера; у края видео плашка сжимается симметрично
   (27j): центр в --x, ширина не больше удвоенного расстояния до ближнего края. Иначе ширину
   резал бы сам left (место справа от него), и справа плашка сжималась бы раньше края. */
.cue {
	--x: 50%;
	position: absolute; left: var(--x); bottom: max(8%, calc(var(--controls, 0px) + 12px));
	transform: translateX(-50%); pointer-events: auto;
	transition: bottom 0.35s ease, left 0.35s ease;
	width: max-content; box-sizing: border-box;
	max-width: min(50%, calc(2 * min(var(--x), 100% - var(--x))));
	padding: 0.2em 0.6em; border-radius: 4px;
	background: rgba(8, 8, 8, 0.75); color: var(--cue-color, #fff); text-align: center;
	font: 500 var(--cue-size, 28px) / 1.3 var(--cue-font, system-ui, sans-serif);
	white-space: pre-wrap;
}
/* Фон плашки (27f): без фона, обводка букв, полупрозрачный (по умолчанию), чёрный. */
.cue[data-plate="none"], .cue[data-plate="outline"] { background: transparent; }
.cue[data-plate="outline"] .lines, .cue[data-plate="outline"] .ru {
	text-shadow: 0 0 3px #000, 0 0 2px #000, 0 1px 3px #000, 0 0 1px #000;
}
.cue[data-plate="outline"] .busy { text-shadow: none; }
.cue[data-plate="black"] { background: #000; }
/* Размер плашки (27j): ширина — шире строки, буквы те же; высота — вверх, текст у низа. */
.cue[data-wide] { width: var(--cue-w); max-width: calc(2 * min(var(--x), 100% - var(--x))); }
.cue[data-tall] {
	min-height: var(--cue-h); box-sizing: border-box;
	display: flex; flex-direction: column; justify-content: flex-end;
}
/* Края плашки: потянуть — ширина (слева и справа, симметрично) или высота (сверху, снизу).
   Невидимы, как края окна macOS (27j): курсор меняется, а рамка плашки проступает, только когда
   мышь на краю и пока тянут — без фона видно, что тянется. */
.edge { position: absolute; z-index: 1; }
.edge.l, .edge.r { top: 0; bottom: 0; width: 10px; cursor: ew-resize; }
.edge.l { left: -5px; }
.edge.r { right: -5px; }
.edge.t, .edge.b { left: 0; right: 0; height: 10px; cursor: ns-resize; }
.edge.t { top: -5px; }
.edge.b { bottom: -5px; }
.cue { outline: 1px solid transparent; outline-offset: 0; transition-property: bottom, left, outline-color; }
.cue:has(> .edge:hover) { outline-color: rgba(255, 255, 255, 0.35); }
/* Плашку тащат (27f): за мышью без задержки. */
.cue[data-dragging] { transition: none; cursor: grabbing; outline: 1px dashed rgba(255, 255, 255, 0.5); }
.cue[data-dragging] .w:hover { background: none; }
/* Перевод под репликой (F2): размытый раскрывается наведением — ему нужны события мыши. */
.ru {
	margin-top: 0.2em; font-size: var(--ru-size, 0.8em); font-family: var(--ru-font, inherit);
	color: var(--ru-color, #ffe9a8); pointer-events: auto; transition: filter 0.15s;
}
.ru[data-look="blur"] { filter: blur(6px); }
.ru[data-look="blur"]:hover { filter: none; }
.ru[data-look="note"] { font-style: italic; color: #ccc; }
/* Перевод готовится (этап 27): блик бежит по надписи, полоса — доля переведённых фраз серии. */
.busy {
	font-style: normal; color: transparent; -webkit-background-clip: text; background-clip: text;
	background-image: linear-gradient(90deg, #8f8f8f 0%, #8f8f8f 35%, #fff 50%, #8f8f8f 65%, #8f8f8f 100%);
	background-size: 250% 100%; animation: busy-shine 1.8s linear infinite;
}
.pct { margin-left: 0.4em; font-style: normal; font-variant-numeric: tabular-nums; color: #8f8f8f; }
.bar {
	position: relative; width: min(14em, 100%); height: 3px; margin: 0.35em auto 0.1em;
	border-radius: 2px; background: rgba(255, 255, 255, 0.14); overflow: hidden;
}
.fill {
	position: absolute; inset: 0 auto 0 0; border-radius: 2px;
	background: linear-gradient(90deg, #4f7cff, #ffe9a8); transition: width 0.4s ease;
}
.bar::after {
	content: ""; position: absolute; inset: 0; width: 30%;
	background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.55), transparent);
	animation: bar-sweep 1.4s ease-in-out infinite;
}
@keyframes busy-shine { from { background-position: 125% 0; } to { background-position: -125% 0; } }
@keyframes bar-sweep { from { transform: translateX(-100%); } to { transform: translateX(340%); } }
@media (prefers-reduced-motion: reduce) {
	.busy, .bar::after { animation: none; }
	.busy { color: #ccc; background: none; }
}
/* Значок запасного перевода: маленький и серый, размывается вместе с переводом.
   Подсказка своя и появляется по наведению на значок. */
.src { position: relative; display: inline-block; margin-left: 0.35em; color: #8a8a8a; }
.src svg { width: 0.75em; height: 0.75em; vertical-align: -0.05em; }
.src .tip {
	display: none; position: absolute; bottom: 140%; right: -0.5em; width: max-content;
	max-width: 22em; padding: 0.4em 0.6em; border-radius: 4px; background: rgba(8, 8, 8, 0.92);
	color: #ddd; font: 400 15px/1.35 system-ui, sans-serif; text-align: left; white-space: normal;
}
.src:hover .tip { display: block; }
/* Слова реплики ловят мышь (F5). Попап — над самим словом, а не над плашкой: до кнопок в нём
   (этап 17) мышь дотягивается от слова. Цвет свой, чтобы не сливался с плашкой (живая проверка 14a). */
.w { pointer-events: auto; border-radius: 3px; }
.w:hover { background: rgba(37, 99, 235, 0.45); }
/* Автосубтитры (этап 11c): ещё не сказанное слово приглушено, его знаки препинания — вместе с ним. */
.w[data-ahead], .mark[data-ahead] { opacity: 0.45; }
/* Идиомы от LLM (F2): тёплая подложка цвета перевода под всем отрезком, как подсветка под мышью. */
.idiom { background: rgba(255, 233, 168, 0.42); border-radius: 4px; }
/* Слова выражения под мышью (F5): подсвечены вместе, как слово под мышью. */
.w[data-lit] { background: rgba(37, 99, 235, 0.45); }
/* Сохранённые слова (F2, этап 17): зелёный текст, по всем сериям. */
.w[data-saved] { color: #39ff8a; }
/* Только что сохранили: слово загорается той же вспышкой, что и ✓. */
.w[data-saved][data-fresh] { animation: word-saved 0.9s ease-out; }
@keyframes word-saved {
	from { color: #fff; text-shadow: 0 0 16px rgba(57, 255, 138, 0.95); }
	to { color: #39ff8a; text-shadow: 0 0 0 rgba(57, 255, 138, 0); }
}
/* Попап — над словами (z-index): приглушённые слова (opacity) рисуются слоем поверх
   непозиционированного соседа и перехватывали мышь на пути к попапу. */
.pop {
	position: absolute; z-index: 3; transform: translate(-50%, calc(-100% - 10px));
	width: max-content; max-width: 16em; padding: 0.35em 0.8em; border-radius: 8px;
	background: #2563eb; color: #fff; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);
	pointer-events: auto; text-align: center; white-space: normal;
	font: 500 20px/1.4 system-ui, sans-serif;
}
.pop .note { font-style: italic; opacity: 0.8; }
/* Идиома (этап 16): выражение и значение над переводами слова, под чертой — само слово. */
.pop .idiom-card { padding-bottom: 0.3em; margin-bottom: 0.3em; border-bottom: 1px solid rgba(255, 255, 255, 0.35); }
.pop .idiom-expr { font-weight: 700; }
.pop .idiom-meaning { font: 400 17px/1.35 system-ui, sans-serif; }
.pop[data-idiom], .pop[data-phrase] { max-width: 22em; }
.lines { user-select: none; -webkit-user-select: none; }
/* Объяснение реплики (этап 15): по клику по слову попап шире, текст слева. */
.pop[data-wide] { max-width: 22em; }
.pop .explanation {
	display: flex; align-items: flex-start; gap: 0.5em;
	margin-top: 0.35em; padding-top: 0.4em; border-top: 1px solid rgba(255, 255, 255, 0.35);
	text-align: left; font: 400 16px/1.4 system-ui, sans-serif;
}
/* Ответ компаньона (27c): реплика рядом с ним, появляется вместе с первыми словами. */
.pop .thread {
	flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.4em;
	max-height: 14em; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin;
}
.pop .say { padding-top: 0.1em; animation: say-in 0.18s ease-out both; }
/* Компаньон думает (27c): три точки по очереди подпрыгивают рядом с ним. */
/* По середине компаньона (34 px): точки на уровне его глаз. */
.pop .dots { display: flex; gap: 0.3em; padding: 0.95em 0.1em 0.5em; animation: say-in 0.18s ease-out both; }
.pop .dots i {
	width: 0.38em; height: 0.38em; border-radius: 50%; background: rgba(255, 255, 255, 0.85);
	animation: dot-bounce 1.1s ease-in-out infinite;
}
.pop .dots i:nth-child(2) { animation-delay: 0.15s; }
.pop .dots i:nth-child(3) { animation-delay: 0.3s; }
@keyframes dot-bounce {
	0%, 60%, 100% { transform: translateY(0); opacity: 0.45; }
	30% { transform: translateY(-0.3em); opacity: 1; }
}
@media (prefers-reduced-motion: reduce) { .pop .dots i { animation: none; } }
/* Клик по ответу — мини-чат (27d): подсказка только при наведении, карточка не шумит. */
.pop .say[data-askable] { cursor: pointer; margin: -0.15em -0.35em; padding: 0.25em 0.35em 0.15em; border-radius: 6px; }
.pop .say[data-askable]:hover { background: rgba(255, 255, 255, 0.12); }
.pop .say[data-askable]:hover::after {
	content: "Ask a follow-up ›"; display: block; margin-top: 0.2em; font-size: 12px; opacity: 0.75;
}
.pop[data-chat] { max-width: 24em; }
.pop .q {
	align-self: flex-end; max-width: 85%; padding: 0.2em 0.6em; border-radius: 10px 10px 2px 10px;
	background: rgba(255, 255, 255, 0.18); font-size: 15px; animation: say-in 0.18s ease-out both;
}
.pop .ask {
	all: unset; box-sizing: border-box; width: 100%; margin-top: 0.1em; padding: 0.35em 0.6em;
	border-radius: 8px; background: rgba(0, 0, 0, 0.24); color: #fff; cursor: text;
	font: 400 15px/1.3 system-ui, sans-serif; user-select: text; -webkit-user-select: text;
}
.pop .ask::placeholder { color: rgba(255, 255, 255, 0.6); }
@keyframes say-in { from { opacity: 0; transform: translateX(-4px); } to { opacity: 1; transform: none; } }
/* Низ попапа (F6, этап 17): «+», после сохранения ✓ в зелёной рамке. Рамка вспыхивает один раз. */
.pop .foot {
	all: unset; box-sizing: border-box; display: block; cursor: pointer; text-align: center;
	width: calc(100% + 1.6em); margin: 0.35em -0.8em -0.35em; padding: 0.05em 0;
	border-top: 1px solid rgba(255, 255, 255, 0.35); border-radius: 0 0 8px 8px;
	font: 600 20px/1.3 system-ui, sans-serif;
}
.pop .foot:hover { background: rgba(255, 255, 255, 0.16); }
.pop .foot[data-saved] {
	background: none; border-top-color: transparent; color: #39ff8a;
	box-shadow: inset 0 0 0 1.5px #39ff8a;
}
.pop .foot[data-saved]:hover { background: rgba(57, 255, 138, 0.14); }
.pop .foot[disabled] { cursor: default; opacity: 0.7; }
.pop .foot[data-fresh] { animation: saved-glow 0.9s ease-out; }
@keyframes saved-glow {
	from { box-shadow: inset 0 0 0 2px #39ff8a, 0 0 18px 3px rgba(57, 255, 138, 0.9); }
	to { box-shadow: inset 0 0 0 1.5px #39ff8a, 0 0 0 0 rgba(57, 255, 138, 0); }
}
/* Хвостик к слову. */
.pop::before {
	content: ""; position: absolute; left: 50%; top: 100%; transform: translateX(-50%);
	border: 7px solid transparent; border-top-color: #2563eb;
}
/* Мостик до слова: мышь проходит щель между словом и попапом, не уходя с него. */
.pop::after { content: ""; position: absolute; left: 0; right: 0; top: 100%; height: 12px; }
/* Плашку подняли в верх плеера (27f): попап — под словом, иначе уйдёт за край. */
.cue[data-high] .pop { transform: translate(-50%, calc(var(--cue-size, 28px) * 1.3 + 10px)); }
.cue[data-high] .pop::after { top: auto; bottom: 100%; }
${STYLE_MENU_CSS}
${COMPANION_STYLE}`;

export interface OverlayOptions {
	/** CSS, прячущий родные субтитры сайта, пока расширение включено. */
	nativeCss: string;
	/** Перевод под репликой (F2, F3): переводы дорожки, режим и способ показа. */
	translation?: {
		control: Pick<TranslationControl, "translations" | "status"> &
			Partial<Pick<TranslationControl, "progress">>;
		mode: ReadonlySignal<Mode>;
		display: ReadonlySignal<Display>;
	};
	/** Попап слова (F5): словарь фона, перевод слова без статьи и объяснение реплики. */
	words?: {
		lookup: WordLookup;
		fallback?: (word: string) => Promise<string | null>;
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
	};
	/** Редактор субтитров (27f): место, размер, шрифт и цвет; нет — как раньше. */
	look?: SubtitleStyleControl;
	/** Галочка «Remove SDH marks» (27k): снята — реплика как есть; нет — пометки убраны. */
	cleanSdh?: ReadonlySignal<boolean>;
}

// Попап закрывается не сразу: мышь успевает дойти со слова до попапа.
const CLOSE_MS = 150;
/**
 * Попап открыт, мышь целится в него (`aimsAt`), а по пути задела другое слово (на второй строке —
 * слова первой): переключаемся не сразу. Дошла до попапа — переключение отменяется; осталась на
 * слове — попап переезжает к нему. Ведут по словам не к попапу — переезжает сразу.
 */
const SWITCH_MS = 250;

export function mountOverlay(initial: HTMLElement, options: OverlayOptions) {
	let container = initial;
	const shown = signal<Cue | null>(null);
	// Текст показанной реплики до очистки (27k).
	const shownRaw = signal<string | undefined>(undefined);
	const raw = computed((): RawView | null => {
		const cue = shown.value;
		const text = shownRaw.value;
		if (!cue || text === undefined || (options.cleanSdh?.value ?? true))
			return null;
		return rawView(text, cue.text);
	});
	// Подсветка автосубтитров (этап 11c): время токенов показанной фразы и время видео.
	const times = signal<number[] | null>(null);
	const now = signal(0);
	const spoken = computed(() => {
		const t = times.value;
		return t ? spokenCount(t, now.value) : null;
	});
	// Перевод раскрыт ↑. Новая фраза приходит со скрытым, повтор той же (↓) — нет.
	const reveal = signal(false);
	const t = options.translation;
	const translation = computed(() => {
		const cue = shown.value;
		if (!cue || !t) return null;
		const translated = t.control.translations.value.get(cue.id);
		const status = t.control.status.value;
		return translationView({
			mode: t.mode.value,
			display: t.display.value,
			reveal: reveal.value,
			ru: translated?.ru,
			pack: status.kind,
			fallback: translated?.fallback,
			vendor: "vendor" in status ? status.vendor : undefined,
			setup: "setup" in status ? status.setup : undefined,
			cloud: status.kind === "ready" ? status.name : undefined,
			progress: t.control.progress?.value ?? undefined,
		});
	});
	const host = document.createElement("div");
	host.id = "words-ex-overlay";
	const root = host.attachShadow({ mode: "open" });
	const style = document.createElement("style");
	style.textContent = STYLE;
	const mountPoint = document.createElement("div");
	root.append(style, mountPoint);
	container.append(host);
	// Идиомы показанной реплики (F2): видны при любом способе показа перевода — это разметка оригинала.
	const idioms = computed((): readonly Idiom[] => {
		const cue = shown.value;
		return (
			(cue && t?.control.translations.value.get(cue.id)?.idioms) || NO_IDIOMS
		);
	});
	// Дорожка показанных реплик: из неё — соседи для слоя 2 и чья это серия.
	const context = signal<SceneContext | null>(null);
	const popup =
		options.words &&
		createPopup(
			shown,
			context,
			options.words,
			idioms,
			(id) => t?.control.translations.peek().get(id)?.ru,
		);
	// Меню оформления по ПКМ (27f): пока открыто, видео стоит, как при чате.
	const menu = signal<MenuAt | null>(null);
	// Открыт мини-чат (27d) или меню: попап закреплён — уход мыши с плашки не считается.
	const held = computed(
		() => (popup?.holding.value ?? false) || menu.value !== null,
	);
	const hover = createZone(() => held.peek());
	// Чат или меню закрыли, а мыши над плашкой уже нет — снимаем наведение (видео пойдёт дальше).
	effect(() => {
		if (!held.value && !root.querySelector(".cue:hover")) hover.zone.leave();
	});
	render(
		h(Overlay, {
			shown,
			raw,
			spoken,
			translation,
			idioms,
			popup,
			zone: hover.zone,
			look: options.look,
			menu,
		}),
		mountPoint,
	);

	const hideNative = document.createElement("style");
	hideNative.textContent = options.nativeCss;

	followFullscreen(host, () => container);

	return {
		/** Сайт заменил контейнер плеера: оверлей переезжает в новый. */
		moveTo(next: HTMLElement) {
			container = next;
			if (!document.fullscreenElement?.contains(host)) next.append(host);
		},
		show(cue: Cue, cueTimes?: number[] | null, rawText?: string) {
			batch(() => {
				if (shown.peek()?.id !== cue.id) reveal.value = false;
				times.value = cueTimes ?? null;
				shownRaw.value = rawText;
				shown.value = cue;
			});
			host.dataset.state = "shown";
		},
		tick(ms: number) {
			now.value = ms;
		},
		setContext(next: SceneContext | null) {
			context.value = next;
		},
		/** Панель плеера заняла `inset` px над его низом (0 — скрыта): плашка встаёт над ней. */
		setControls(inset: number) {
			host.style.setProperty("--controls", `${inset}px`);
		},
		hide() {
			reveal.value = false;
			shown.value = null;
			host.dataset.state = "hidden";
			// Плашка исчезла из-под мыши — `pointerleave` не придёт.
			hover.zone.leave();
		},
		/** Мышь пришла на субтитры или ушла с них вместе с попапом (С2 п. 2). */
		onHover: hover.onHover,
		/** Мини-чат открыт или закрыт (27d): пока открыт, видео стоит. */
		onHold(cb: (holding: boolean) => void) {
			effect(() => cb(held.value));
		},
		toggleReveal() {
			if (shown.peek()) reveal.value = !reveal.peek();
		},
		// Выключено (F2) — родные субтитры сайта на месте.
		setNative(visible: boolean) {
			if (visible) hideNative.remove();
			else if (!hideNative.isConnected) document.head.append(hideNative);
		},
		/** CSS, прячущий субтитры сайта, сменился (Л4: найден элемент реплики чужого плеера). */
		setNativeCss(css: string) {
			hideNative.textContent = css;
		},
		/** Кадр перестал быть главным (Л4): плашка не видна, пока он не станет главным снова. */
		setHidden(hidden: boolean) {
			host.style.display = hidden ? "none" : "";
		},
	};
}

/**
 * Наведение на плашку. «Пришла» — только по настоящему движению мыши: когда реплика появляется
 * под неподвижным курсором, Chrome шлёт события без смещения, и без этой проверки видео вставало
 * бы на каждой новой фразе.
 */
function createZone(pinned: () => boolean = () => false) {
	const cbs: ((inside: boolean) => void)[] = [];
	let inside = false;
	const emit = (next: boolean) => {
		if (inside === next) return;
		inside = next;
		for (const cb of cbs) cb(next);
	};
	return {
		zone: {
			move(event: PointerEvent) {
				if (event.movementX || event.movementY) emit(true);
			},
			leave() {
				if (!pinned()) emit(false);
			},
		},
		onHover: (cb: (inside: boolean) => void) => void cbs.push(cb),
	};
}

/**
 * Попап слова. Статьи всех слов реплики запрашиваются у фона, как только она показана: к
 * наведению они уже в памяти, и попап рисуется сразу (≤ 100 мс, этап 14). Не успели —
 * попап ждёт тот же ответ.
 *
 * Наведение — только словарь. Клик по слову — объяснение реплики (F13), потоком под переводами.
 * Его не отменяем, даже если попап закрыли: оплачено — пусть ляжет в кэш.
 */
function createPopup(
	shown: ReadonlySignal<Cue | null>,
	context: ReadonlySignal<SceneContext | null>,
	words: NonNullable<OverlayOptions["words"]>,
	idioms: ReadonlySignal<readonly Idiom[]>,
	ruOf: (id: string) => string | undefined,
) {
	const hovered = signal<{ i: number; left: number; top: number } | null>(null);
	const articles = signal<Record<string, DictEntry[]> | null>(null);
	// Строки переводчика для слов без статьи — на всю вкладку: имена повторяются.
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
		if (!cue) return;
		const id = cue.id;
		words.lookup
			.lookupWords(tokenize(cue.text).map((token) => token.text))
			.then(
				(found) => {
					if (cueId === id) articles.value = found;
				},
				(error: unknown) => {
					console.warn("[Words EX] словарь не ответил", error);
					if (cueId === id) articles.value = {};
				},
			);
	});

	const saveOf = (lemmas: string[]) => {
		const saved = words.collection?.saved.value;
		return context.value?.videoKey && saved
			? {
					ids: savedFor(lemmas, saved),
					...(knownFor(lemmas, words.known?.value ?? []) && { known: true }),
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
	const view = computed((): PopupView | null => {
		const hover = hovered.value;
		const cue = shown.value;
		const sel = selected.value;
		if (sel && cue) {
			// Выделенное мышью словосочетание (F5): словарь, нет статьи — Chrome. Идиом тут нет.
			const phrase = phraseOf(cue, sel.from, sel.to);
			const found = phrases.value.get(dictKey(phrase));
			const explain = expanded.value ? explainOf(explainId(cue, phrase)) : {};
			const at = { left: sel.left, top: sel.top, phrase: true };
			if (!found)
				return {
					...at,
					card: { kind: "loading", word: phrase },
					...explain,
				};
			const card = wordCard(phrase, found, meaningsLang.value);
			const save = saveOf(termLemmas(phrase, found));
			return {
				...at,
				card,
				...(card.kind === "unknown" && {
					// Без статьи по-английски спросить некого (27h): сразу «нет в словаре».
					fallback:
						meaningsLang.value === "en"
							? null
							: fallbacks.value.get(dictKey(phrase)),
				}),
				...explain,
				...(save && { save }),
			};
		}
		if (!hover || !cue) return null;
		const token = tokenize(cue.text)[hover.i];
		if (!token) return null;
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
		);
		// Артикль (`note`) в слова не берём; выражение — по статье всего выражения.
		const save =
			card.kind === "note"
				? undefined
				: idiom
					? saveOf(
							termLemmas(
								idiom.text,
								phrases.value.get(dictKey(idiom.text)) ?? [],
							),
						)
					: saveOf(termLemmas(token.text, found[token.text] ?? []));
		return {
			left: hover.left,
			top: hover.top,
			card,
			...(card.kind === "unknown" && {
				// Без статьи по-английски спросить некого (27h): сразу «нет в словаре».
				fallback:
					meaningsLang.value === "en"
						? null
						: fallbacks.value.get(dictKey(token.text)),
			}),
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
	const marked = computed((): ReadonlySet<number> => {
		const cue = shown.value;
		const found = articles.value;
		const saved = words.collection?.saved.value ?? [];
		const known =
			words.knownHighlight?.value === false ? [] : (words.known?.value ?? []);
		if (!cue || !found || (!saved.length && !known.length)) return NO_TOKENS;
		return savedTokens(tokenize(cue.text), found, litWords(saved, known));
	});

	// Слова нет в словаре — один запрос переводчику на слово за вкладку.
	const asked = new Set<string>();
	effect(() => {
		const card = view.value?.card;
		// Запасной перевод слова — Chrome, он знает только en→ru (27h).
		if (
			card?.kind !== "unknown" ||
			!words.fallback ||
			meaningsLang.peek() === "en"
		)
			return;
		const key = dictKey(card.word);
		if (asked.has(key)) return;
		asked.add(key);
		const set = (line: string | null) => {
			fallbacks.value = new Map(fallbacks.peek()).set(key, line);
		};
		words.fallback(card.word).then(set, () => set(null));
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
	/** `at` — где мышь: целится в открытый попап — переключение с задержкой. Клик — без неё. */
	const enter = (i: number, el: HTMLElement, pressed = false, at?: Point) => {
		keep();
		const drag = dragging.peek();
		if (drag && pressed) {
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
		if (sel && i >= sel.from && i <= sel.to) return;
		if (sel) {
			selected.value = null;
			expanded.value = false;
		}
		if (hovered.peek()?.i === i) return;
		const cueEl = el.closest(".cue");
		const pop = cueEl?.querySelector(".pop")?.getBoundingClientRect();
		if (
			hovered.peek() &&
			at &&
			lastPoint &&
			pop &&
			aimsAt(lastPoint, at, pop, cueEl?.hasAttribute("data-high"))
		) {
			switching = setTimeout(() => {
				if (el.isConnected) show(i, el);
			}, SWITCH_MS);
			return;
		}
		show(i, el);
	};
	const show = (i: number, el: HTMLElement) => {
		expanded.value = false;
		since = performance.now();
		// Координаты — от плашки (`.cue`): попап лежит в ней. Рамки, а не `offsetTop`: у строчного
		// span он считается от строки, а не от верха слова.
		const word = el.getBoundingClientRect();
		const box = el.closest(".cue")?.getBoundingClientRect();
		hovered.value = {
			i,
			left: word.left + word.width / 2 - (box?.left ?? 0),
			top: word.top - (box?.top ?? 0),
		};
	};
	/** Отпустили кнопку после протяжки: слова `from..to` стали выделением, ищем перевод фразы. */
	const select = (from: number, to: number, cueEl: HTMLElement) => {
		const cue = shown.peek();
		const first = cueEl.querySelector(`.w[data-i="${from}"]`);
		const last = cueEl.querySelector(`.w[data-i="${to}"]`);
		if (!cue || !first || !last) return;
		keep();
		const a = first.getBoundingClientRect();
		const b = last.getBoundingClientRect();
		const box = cueEl.getBoundingClientRect();
		const sameLine = Math.abs(a.top - b.top) < 1;
		const center = sameLine ? (a.left + b.right) / 2 : a.left + a.width / 2;
		batch(() => {
			hovered.value = null;
			expanded.value = false;
			selected.value = {
				from,
				to,
				left: center - box.left,
				top: Math.min(a.top, b.top) - box.top,
			};
		});
		findPhrase(phraseOf(cue, from, to));
	};

	// Статья словосочетания или выражения: один запрос на фразу за вкладку.
	function findPhrase(phrase: string) {
		const key = dictKey(phrase);
		if (phrases.peek().has(key)) return;
		const set = (found: DictEntry[] | null) => {
			phrases.value = new Map(phrases.peek()).set(key, found);
		};
		set(null);
		words.lookup.lookupWords([phrase]).then(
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
			phrases.peek().get(dictKey(term)) ?? articles.peek()?.[term];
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
		const before = marked.peek();
		saving = true;
		collection
			.add({
				videoKey,
				cue,
				term,
				meaning,
				...(exampleTranslation && { exampleTranslation }),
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
							},
							lemma,
						);
						if (answer.kind === "word")
							await collection.refine(id, { term, meaning }, answer);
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
	return {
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
					const cueEl = el.closest(".cue");
					if (cueEl instanceof HTMLElement) select(from, to, cueEl);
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
					select(from, to, cueEl);
				}
			},
			leave,
		},
		on: { keep, leave, add, remove, openChat, ask, closeChat },
		/** Чат открыт: попап закреплён, видео держим на паузе. */
		holding: computed(() => chatting.value !== null),
	};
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

const NO_IDIOMS: readonly Idiom[] = [];
const NO_TOKENS: ReadonlySet<number> = new Set();
