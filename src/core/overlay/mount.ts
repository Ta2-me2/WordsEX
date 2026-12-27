import {
	batch,
	computed,
	effect,
	type ReadonlySignal,
	signal,
} from "@preact/signals";
import { h, render } from "preact";
import { type RawView, rawView } from "../clean";
import type { Cue } from "../cues";
import { spokenCount } from "../highlight";
import { followUiLang } from "../i18n";
import type { Mode } from "../navigation";
import type { SceneContext } from "../session";
import type { SubtitleStyleControl } from "../subtitle-style";
import type { TranslationControl } from "../translate-runner";
import { type Display, type Idiom, translationView } from "../translation";
import { COMPANION_STYLE } from "./Companion";
import { fitCue } from "./fit";
import { followFullscreen } from "./fullscreen";
import { Overlay } from "./Overlay";
import { createPopup, NO_IDIOMS, type PopupWords } from "./popup";
import { POPUP_STYLE } from "./popup-style";
import { type MenuAt, STYLE_MENU_CSS } from "./StyleMenu";

const STYLE = `
:host { position: absolute; inset: 0; pointer-events: none; z-index: 60; }
/* Плашка ловит мышь целиком (С2 п. 2): иначе в щелях между словами наведение мигает.
   Видна панель плеера — плашка над ней (--controls — высота панели от адаптера сайта), иначе
   на своём месте: ползунок и кнопки остаются под мышью.
   Ширина — по тексту, не больше половины плеера; у края видео плашка сжимается симметрично
   (27j): центр в --x, ширина не больше удвоенного расстояния до ближнего края (--room). Иначе
   ширину резал бы сам left (место справа от него), и справа плашка сжималась бы раньше края. */
.cue {
	--x: 50%; --room: calc(2 * min(var(--x), 100% - var(--x))); --letter-outline: 0 0 #0000;
	position: absolute; left: var(--x); bottom: max(8%, calc(var(--controls, 0px) + 12px));
	transform: translateX(-50%); pointer-events: auto;
	transition: bottom 0.35s ease, left 0.35s ease;
	width: max-content; box-sizing: border-box;
	max-width: min(50%, var(--room));
	padding: 0.2em 0.6em; border-radius: 4px;
	background: rgba(8, 8, 8, 0.75); color: var(--cue-color, #fff); text-align: center;
	font: 500 var(--cue-size, 28px) / 1.3 var(--cue-font, system-ui, sans-serif);
	white-space: pre-wrap;
}
/* Фон плашки (27f): без фона, обводка букв, полупрозрачный (по умолчанию), чёрный. Обводка — в
   переменной: свечение слов и вспышка «+» рисуются вместе с ней, а не вместо неё (этап 34). */
.cue[data-plate="none"], .cue[data-plate="outline"] { background: transparent; }
.cue[data-plate="outline"] { --letter-outline: 0 0 3px #000, 0 0 2px #000, 0 1px 3px #000, 0 0 1px #000; }
.cue[data-plate="outline"] .lines, .cue[data-plate="outline"] .ru { text-shadow: var(--letter-outline); }
.cue[data-plate="outline"] .busy { text-shadow: none; }
.cue[data-plate="black"] { background: #000; }
/* Размер плашки (27j): ширина — шире строки, буквы те же; высота — вверх, текст у низа. */
.cue[data-wide] { width: var(--cue-w); max-width: var(--room); }
/* Не выше двух строк (этап 36): длинной фразе ширину подбирает fit.ts. Потолок — строка в 42 знака,
   норма субтитров; своя ширина (--cue-w) может быть и больше. */
.cue[data-fit] { max-width: var(--room); }
.cue[data-fit="most"] { width: max(var(--cue-w, 0px), min(92%, 42ch + 1.2em)); }
.cue[data-fit="set"] { width: var(--fit); min-width: min-content; }
.lines, .ru { text-wrap: balance; }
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
	font-weight: var(--ru-weight, 500);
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
.pct { margin-inline-start: 0.4em; font-style: normal; font-variant-numeric: tabular-nums; color: #8f8f8f; }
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
.src { position: relative; display: inline-block; margin-inline-start: 0.35em; color: #8a8a8a; }
.src svg { width: 0.75em; height: 0.75em; vertical-align: -0.05em; }
.src .tip {
	display: none; position: absolute; bottom: 140%; inset-inline-end: -0.5em; width: max-content;
	max-width: 22em; padding: 0.4em 0.6em; border-radius: 4px; background: rgba(8, 8, 8, 0.92);
	color: #ddd; font: 400 15px/1.35 system-ui, sans-serif; text-align: start; white-space: normal;
}
.src:hover .tip { display: block; }
/* Слова реплики ловят мышь (F5). Попап — над самим словом, а не над плашкой: до кнопок в нём
   (этап 17) мышь дотягивается от слова. Цвет свой, чтобы не сливался с плашкой (живая проверка 14a). */
.w { pointer-events: auto; border-radius: 3px; }
.w:hover { background: rgba(37, 99, 235, 0.45); }
/* Автосубтитры (этап 11c): ещё не сказанное слово приглушено, его знаки препинания — вместе с ним. */
.w[data-ahead], .mark[data-ahead] { opacity: 0.45; }
/* Слова выражения под мышью (F5): подсвечены вместе, как слово под мышью. */
.w[data-lit] { background: rgba(37, 99, 235, 0.45); }
/* Выделенные слова (этап 34) — цветом текста и мягким свечением. Идиомы от LLM (F2) — золотые, цвет
   даёт idiomColor; свечение теплее текста: того же цвета оно на чёрном уходит в хаки. Сохранённые
   слова (этап 17) — зелёные по всем сериям, и внутри идиомы тоже. */
.idiom .w { color: var(--idiom, #ffc83d); --glow: rgb(255, 180, 40); }
.w[data-saved] { color: #39ff8a; --glow: rgba(57, 255, 138, 0.9); }
.idiom .w, .w[data-saved] { text-shadow: var(--letter-outline), 0 0 0.5em var(--glow); }
/* Только что сохранили: слово загорается той же вспышкой, что и ✓. Идиома сама не вспыхивает: она
   известна заранее, а вспышка — ответ на «+». */
.w[data-saved][data-fresh] { animation: word-saved 0.9s ease-out; }
@keyframes word-saved {
	from { color: #fff; text-shadow: var(--letter-outline), 0 0 16px rgba(57, 255, 138, 0.95); }
}
/* Жирность — у текста, а не у плашки (этап 33): попап слова живёт в плашке и стал бы жирным. */
.lines { font-weight: var(--cue-weight, 500); user-select: none; -webkit-user-select: none; }
${POPUP_STYLE}/* Плашку подняли в верх плеера (27f): попап — под словом, иначе уйдёт за край. */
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
			Partial<Pick<TranslationControl, "progress" | "settled">>;
		mode: ReadonlySignal<Mode>;
		display: ReadonlySignal<Display>;
	};
	/** Попап слова (F5): словарь фона, перевод слова без статьи и объяснение реплики. */
	words?: PopupWords;
	/** Редактор субтитров (27f): место, размер, шрифт и цвет; нет — как раньше. */
	look?: SubtitleStyleControl;
	/** Галочка «Remove SDH marks» (27k): снята — реплика как есть; нет — пометки убраны. */
	cleanSdh?: ReadonlySignal<boolean>;
}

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
			settled: t.control.settled?.value,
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
	// Подписи, попап и меню — по направлению языка интерфейса (30b); реплика — по своему языку.
	followUiLang(mountPoint);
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

	// Плеер сменил размер или страница догрузила шрифт («Netflix Sans») — ширина плашки заново.
	const refit = () => {
		const cue = root.querySelector<HTMLElement>(".cue");
		if (cue) fitCue(cue);
	};
	new ResizeObserver(refit).observe(host);
	document.fonts.addEventListener("loadingdone", refit);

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
