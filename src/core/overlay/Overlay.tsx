import { type ReadonlySignal, type Signal, useComputed } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { useCallback, useLayoutEffect, useMemo, useRef } from "preact/hooks";
import type { RawView } from "../clean";
import { type Cue, type Token, tokenize } from "../cues";
import { idiomSegments } from "../idioms";
import {
	type CueBox,
	type CuePlace,
	clampBox,
	FONTS,
	fontWeight,
	idiomColor,
	type SubtitleStyle,
	type SubtitleStyleControl,
	withoutLayout,
} from "../subtitle-style";
import type { Idiom, TranslationView } from "../translation";
import { fitCue } from "./fit";
import { NO_IDIOMS, type PopupRow } from "./popup";
import { type MenuAt, StyleMenu } from "./StyleMenu";
import { type PopupHandlers, type PopupView, WordPopup } from "./WordPopup";

/** Наведение на слова реплики (F5): по нему открывается попап. */
export interface WordHover {
	/**
	 * `pressed` — левая кнопка зажата: идёт протяжка, а не наведение. `at` — где мышь: по ней
	 * видно, целится ли она в открытый попап (27j).
	 */
	enter(
		i: number,
		el: HTMLElement,
		pressed?: boolean,
		at?: { x: number; y: number },
	): void;
	/** Нажатие на слове: может начаться выделение (этап 16). */
	down?(i: number): void;
	/** Отпустили на плашке мимо слов: конец выделения. */
	up?(cue: HTMLElement): void;
	/** Отпустили на слове: клик по нему (объяснение реплики, F13) или конец выделения. */
	click?(i: number, el: HTMLElement): void;
	/** Плашку схватили (27f): выделение и попап отменяются. */
	cancel?(): void;
	leave(): void;
}

// Клик по субтитрам — объяснение реплики, а не пауза сайта: до плеера он не доходит.
// Выделение мышью — своё, по pointer-событиям слов (этап 16): родное в Shadow DOM ненадёжно.
const SWALLOWED = [
	"pointerdown",
	"pointerup",
	"mousedown",
	"mouseup",
	"click",
	"dblclick",
] as const;
const stop = (event: Event) => event.stopPropagation();
function swallow(el: HTMLElement | null) {
	for (const type of SWALLOWED) el?.addEventListener(type, stop);
}

const useAhead = (i: number, spoken?: ReadonlySignal<number | null>) =>
	useComputed(() => {
		const n = spoken?.value;
		return n !== null && n !== undefined && i >= n;
	});

// Знаки препинания при слове: ещё не сказанное слово приглушено вместе с ними (этап 11c).
function Mark({
	text,
	owner,
	spoken,
}: {
	text: string;
	owner: number;
	spoken?: ReadonlySignal<number | null>;
}) {
	const ahead = useAhead(owner, spoken);
	return (
		<span class="mark" data-ahead={ahead.value || undefined}>
			{text}
		</span>
	);
}

// Слово реплики. Ещё не сказанное (автосубтитры, этап 11c) приглушено: на смене подсветки
// перерисовывается только это слово, а не плашка.
function Word({
	token,
	hover,
	spoken,
	idiom,
	lit,
	marked,
	flashed,
}: {
	token: Token;
	hover?: WordHover;
	spoken?: ReadonlySignal<number | null>;
	/** Слово входит в идиому (этап 16): золотое (этап 34). */
	idiom?: boolean;
	/** Слова выражения под мышью, подсвеченные вместе. */
	lit?: ReadonlySignal<ReadonlySet<number>>;
	/** Сохранённые в коллекцию слова реплики (этап 17). */
	marked?: ReadonlySignal<ReadonlySet<number>>;
	/** Только что сохранённые слова: вспышка. */
	flashed?: ReadonlySignal<ReadonlySet<number>>;
}) {
	const ahead = useAhead(token.i, spoken);
	const on = useComputed(() => lit?.value.has(token.i) ?? false);
	const saved = useComputed(() => marked?.value.has(token.i) ?? false);
	const fresh = useComputed(() => flashed?.value.has(token.i) ?? false);
	return (
		<span
			class="w"
			data-i={token.i}
			data-ahead={ahead.value || undefined}
			data-idiom={idiom || undefined}
			data-lit={on.value || undefined}
			data-saved={saved.value || undefined}
			data-fresh={fresh.value || undefined}
			onPointerDown={(e) => e.button === 0 && hover?.down?.(token.i)}
			onPointerEnter={(e) =>
				hover?.enter(token.i, e.currentTarget, (e.buttons & 1) === 1, {
					x: e.clientX,
					y: e.clientY,
				})
			}
			// Объяснение — только левой кнопкой: ПКМ открывает меню оформления (27f).
			onPointerUp={(e) =>
				e.button === 0 && hover?.click?.(token.i, e.currentTarget)
			}
			onPointerLeave={() => hover?.leave()}
		>
			{token.text}
		</span>
	);
}

// Строки реплики; слова — span с номером токена (F5): на них встаёт попап.
function CueLines({
	text: cleanText,
	raw,
	hover,
	spoken,
	idioms,
	lit,
	marked,
	flashed,
}: {
	text: string;
	/** Реплика как есть (27k): исходный текст, строки и тире — его, пометки — простым текстом. */
	raw?: RawView | null;
	hover?: WordHover;
	spoken?: ReadonlySignal<number | null>;
	idioms: readonly Idiom[];
	lit?: ReadonlySignal<ReadonlySet<number>>;
	marked?: ReadonlySignal<ReadonlySet<number>>;
	flashed?: ReadonlySignal<ReadonlySet<number>>;
}) {
	const text = raw?.text ?? cleanText;
	const tokens = raw?.tokens ?? tokenize(text);
	const marks = raw?.marks ?? [];
	const segs = idiomSegments(text, idioms, tokens);
	// Отрезок идиомы, в который целиком попадает `[s, e)`; нет — -1.
	const segOf = (s: number, e: number) =>
		segs.findIndex((g) => g.start <= s && e <= g.end);
	const lines = text.split("\n");
	// Тире диалога рисуем сами только у очищенной реплики: в исходной они свои.
	const dialogue = !raw && lines.length > 1;
	let offset = 0;
	return (
		<>
			{lines.map((line) => {
				const from = offset;
				const to = from + line.length;
				offset = to + 1;
				const parts: ComponentChildren[] = dialogue ? ["– "] : [];
				// Слова отрезка идиомы и пробелы между ними — в одном `.idiom` (этап 16): по нему слова
				// золотые (этап 34).
				let group: { seg: number; items: ComponentChildren[] } | null = null;
				const flush = () => {
					if (group)
						parts.push(
							<span class="idiom" key={`idiom-${group.seg}`}>
								{group.items}
							</span>,
						);
					group = null;
				};
				const push = (item: ComponentChildren, seg: number) => {
					if (group && group.seg !== seg) flush();
					if (seg < 0) return void parts.push(item);
					group ??= { seg, items: [] };
					group.items.push(item);
				};
				// Кусок промежутка: знаки — со своим словом, пробелы — сами по себе.
				const piece = (s: number, e: number, owner?: Token) => {
					if (s >= e) return;
					const part = text.slice(s, e);
					push(
						owner ? (
							<Mark
								key={`mark-${s}`}
								text={part}
								owner={owner.i}
								spoken={spoken}
							/>
						) : (
							part
						),
						segOf(s, e),
					);
				};
				// Промежуток между словами: «, » — запятая левому слову, «"» перед словом — правому.
				const gap = (s: number, e: number, left?: Token, right?: Token) => {
					const spaces = /\s+\S*$/.exec(text.slice(s, e));
					if (!spaces) return piece(s, e, left ?? right);
					const blank = s + spaces.index;
					const word = text.slice(blank, e).trimStart().length;
					piece(s, blank, left);
					piece(blank, e - word);
					piece(e - word, e, right);
				};
				// Промежуток с пометками (27k): пометка — простой текст без слова-хозяина, знаки до
				// неё — левому слову, после — правому.
				const between = (s: number, e: number, left?: Token, right?: Token) => {
					let pos = s;
					let owner = left;
					for (const m of marks) {
						if (m.end <= pos || m.start >= e) continue;
						const start = Math.max(pos, m.start);
						const end = Math.min(m.end, e);
						gap(pos, start, owner);
						push(
							<span class="sdh" key={`sdh-${start}`}>
								{text.slice(start, end)}
							</span>,
							segOf(start, end),
						);
						pos = end;
						owner = undefined;
					}
					gap(pos, e, owner, right);
				};
				let at = from;
				let last: Token | undefined;
				for (const token of tokens) {
					if (token.start < from || token.end > to) continue;
					const seg = segOf(token.start, token.end);
					between(at, token.start, last, token);
					// Ключ — номер токена: у компонента слова он не меняется, и подсветка не устаревает.
					push(
						<Word
							key={token.i}
							token={token}
							hover={hover}
							spoken={spoken}
							idiom={seg >= 0}
							lit={lit}
							marked={marked}
							flashed={flashed}
						/>,
						seg,
					);
					at = token.end;
					last = token;
				}
				between(at, to, last);
				flush();
				return <div class="line">{parts}</div>;
			})}
		</>
	);
}

// «Облако перечёркнуто» (по мотивам Lucide `cloud-off`, ISC): перевели не облаком.
// Рамка шире 24×24 на 1 с каждой стороны: правая дуга облака с обводкой выходит за 24.
function CloudOff() {
	return (
		<svg
			viewBox="-1 -1 26 26"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<path d="m2 2 20 20" />
			<path d="M5.782 5.782A7 7 0 0 0 9 19h8.5a4.5 4.5 0 0 0 1.307-.193" />
			<path d="M21.532 16.5A4.5 4.5 0 0 0 17.5 8h-1.79A7.008 7.008 0 0 0 10 5.07" />
		</svg>
	);
}

/** Фраза, которую говорят сейчас (этап 35). */
export interface LivePhrase {
	cue: Cue;
	raw: RawView | null;
	/** Сколько слов уже сказано. */
	spoken: ReadonlySignal<number>;
}

/**
 * Что говорят сейчас — под прошлой фразой: слова светлеют, когда их говорят. Зелёного и золотого
 * здесь нет: взгляд должен оставаться на прошлой.
 */
function Live({
	phrase: { cue, raw, spoken },
	popup,
}: {
	phrase: LivePhrase;
	popup?: { row(cue: Cue): PopupRow };
}) {
	// Ключ строки — id фразы: у компонента она всегда та же.
	const words = useMemo(() => popup?.row(cue), []);
	return (
		<div class="live" data-testid="live" dir="auto" data-cue={cue.id}>
			<CueLines
				text={cue.text}
				raw={raw}
				hover={words?.hover}
				spoken={spoken}
				idioms={NO_IDIOMS}
				lit={words?.lit}
			/>
		</div>
	);
}

// Удержание на слове, после которого плашку можно тащить вверх, вниз и наискось (27f). Раньше сдвинули
// или повели вбок — это протяжка по словам, сколько бы ни держали (этап 37, DECISIONS п. 313).
// Мимо слов (перевод, поля плашки) тащим сразу, как сдвинули на `MOVE_PX`.
const HOLD_MS = 300;
const MOVE_PX = 4;
/** Вбок — сдвиг по горизонтали хотя бы вдвое больше, чем по вертикали. */
const SIDEWAYS = 2;
/** Ближе этого к середине плеера центр плашки прилипает к ней. */
const SNAP_PX = 8;
/** Плашку, упёртую в край, можно сжать до этой доли плеера с каждой стороны от центра. */
const MIN_HALF = 0.1;

/** Плашка выше середины плеера: попап слова — под словом, иначе уйдёт за верх. */
const HIGH = 0.55;

/** CSS-переменные и место плашки по стилю (27f). */
function cueStyle(style: SubtitleStyle | undefined) {
	if (!style) return undefined;
	const vars: Record<string, string> = {
		"--cue-size": `${style.cue.size}px`,
		"--cue-font": FONTS[style.cue.font].family,
		"--cue-weight": fontWeight(style.cue.font),
		"--cue-color": style.cue.color,
		"--idiom": idiomColor(style.cue.color),
		"--ru-size": `${style.ru.size}px`,
		"--ru-font": FONTS[style.ru.font].family,
		"--ru-weight": fontWeight(style.ru.font),
		"--ru-color": style.ru.color,
	};
	if (style.place) {
		vars["--x"] = `${style.place.x * 100}cqw`;
		vars.bottom = `max(${style.place.y * 100}%, calc(var(--controls, 0px) + 12px))`;
	}
	// Размер (27j): ширина — от центра в обе стороны, высота — вверх (низ на месте).
	if (style.box?.w !== undefined) vars["--cue-w"] = `${style.box.w * 100}%`;
	if (style.box?.h !== undefined) vars["--cue-h"] = `${style.box.h * 100}%`;
	return vars;
}

interface Grab {
	pointer: number;
	/**
	 * Тянут за край (27j): `l`/`r` — ширина (симметрично), `t` — высота вверх, `b` — высота вниз
	 * (верх на месте); нет — двигают плашку.
	 */
	edge?: "l" | "r" | "t" | "b";
	x0: number;
	y0: number;
	onWord: boolean;
	/** Слово продержали `HOLD_MS`: плашку можно тащить. */
	held: boolean;
	timer?: ReturnType<typeof setTimeout>;
	active: boolean;
	/** Центр и низ плашки в начале, размеры плеера и плашки — px. */
	cx: number;
	bottom: number;
	w: number;
	h: number;
	cw: number;
	ch: number;
}

/** Мышь на плашке субтитров или в попапе (С2 п. 2): по ней ставится пауза при наведении. */
export interface CueZone {
	move(event: PointerEvent): void;
	leave(): void;
}

export function Overlay({
	shown,
	raw,
	spoken,
	translation,
	idioms,
	hint,
	onTurn,
	popup,
	zone,
	look,
	menu,
}: {
	shown: Signal<Cue | null>;
	/** Реплика как есть, с SDH-пометками (27k); `null` — очищенная. */
	raw?: ReadonlySignal<RawView | null>;
	/** Сколько слов показанной фразы уже сказано; `null` — подсветки нет. */
	spoken?: ReadonlySignal<number | null>;
	translation: ReadonlySignal<TranslationView | null>;
	/** Идиомы показанной реплики (F2): золотые при любом способе показа перевода. */
	idioms: ReadonlySignal<readonly Idiom[]>;
	/** Подсказка по ↑ (этап 35): `shown` — прошлая фраза, `live` — что говорят сейчас. */
	hint?: ReadonlySignal<{ live: LivePhrase | null } | null>;
	/** Прошлая фраза подсказки сменилась, плашка уже нужной ширины: карусель едет. */
	onTurn?: (plate: HTMLElement) => void;
	zone?: CueZone;
	popup?: {
		view: ReadonlySignal<PopupView | null>;
		hover: WordHover;
		on: PopupHandlers;
		/** Номера слов выражения под мышью. */
		lit: ReadonlySignal<ReadonlySet<number>>;
		/** Номера сохранённых слов реплики (этап 17). */
		marked: ReadonlySignal<ReadonlySet<number>>;
		/** Номера только что сохранённых слов: вспышка. */
		flashed: ReadonlySignal<ReadonlySet<number>>;
		/** Слова одной из фраз плашки (этап 35). */
		row(cue: Cue): PopupRow;
	};
	/** Оформление и место плашки (27f): тащить, двойной клик — на место, ПКМ — меню. */
	look?: SubtitleStyleControl;
	/** Открытое меню оформления; пока открыто — видео стоит. */
	menu?: Signal<MenuAt | null>;
}) {
	const grab = useRef<Grab | null>(null);
	const plate = useRef<HTMLElement | null>(null);
	const hold = useCallback((el: HTMLElement | null) => {
		plate.current = el;
		swallow(el);
	}, []);
	// Плашка перерисовалась: другая фраза, перевод, шрифт, место — ширина подбирается заново, до
	// отрисовки. Подсветка слов сюда не попадает: она меняет только сами слова.
	useLayoutEffect(() => {
		if (plate.current) fitCue(plate.current);
	});
	const cue = shown.value;
	const view = translation.value;
	const style = look?.style.value;
	const hinted = Boolean(hint?.value);
	const live = hint?.value?.live;
	const asked = hinted ? cue?.id : undefined;
	// После подбора ширины: путь карусели — по ней.
	useLayoutEffect(() => {
		if (asked !== undefined && plate.current) onTurn?.(plate.current);
	}, [asked]);
	// В подсказке две фразы, и у каждой свои номера слов: попап должен знать, чьё это слово.
	const words = useMemo(
		() => (hinted && cue ? popup?.row(cue) : popup),
		[hinted, cue?.id],
	);

	/**
	 * Новый размер по краю: ширина растёт вдвое от сдвига края (симметрично); высота — за верх
	 * вверх, за низ вниз (тогда низ плашки опускается, верх стоит).
	 */
	const resize = (g: Grab, e: PointerEvent): CueBox | undefined => {
		const box = look?.style.peek().box ?? {};
		const dy = e.clientY - g.y0;
		if (g.edge === "t") return clampBox({ ...box, h: (g.ch - dy) / g.h });
		if (g.edge === "b")
			return clampBox({ ...box, h: (g.ch + Math.min(dy, g.bottom)) / g.h });
		const dx = e.clientX - g.x0;
		const grow = g.edge === "r" ? dx : -dx;
		return clampBox({ ...box, w: (g.cw + 2 * grow) / g.w });
	};
	const place = (g: Grab, e: PointerEvent): CuePlace => {
		// Центр можно увести и за полширины от края: плашка упрётся и сожмётся (CSS) — до
		// пятой части плеера.
		const half = Math.min(g.cw / 2, g.w * MIN_HALF);
		let cx = Math.min(g.w - half, Math.max(half, g.cx + e.clientX - g.x0));
		let bottom = Math.min(
			g.h - g.ch,
			Math.max(0, g.bottom - (e.clientY - g.y0)),
		);
		// Невидимые направляющие (27j): центр плашки прилипает к середине плеера.
		if (Math.abs(cx - g.w / 2) < SNAP_PX) cx = g.w / 2;
		if (Math.abs(bottom + g.ch / 2 - g.h / 2) < SNAP_PX)
			bottom = g.h / 2 - g.ch / 2;
		return { x: g.w ? cx / g.w : 0.5, y: g.h ? bottom / g.h : 0 };
	};
	/**
	 * Низ плашки, когда её тянут за нижний край: ходит ровно на столько, на сколько изменилась
	 * высота (`box`), — верх стоит, а упёрлась высота в предел — плашка не съезжает.
	 */
	const lowered = (g: Grab, box: CueBox | undefined): CuePlace => {
		const grown = (box?.h ?? 0) * g.h - g.ch;
		const bottom = Math.max(0, g.bottom - Math.max(grown, -g.bottom));
		return { x: g.w ? g.cx / g.w : 0.5, y: g.h ? bottom / g.h : 0 };
	};
	const begin = (el: HTMLElement) => {
		const g = grab.current;
		if (!g || g.active) return;
		clearTimeout(g.timer);
		g.active = true;
		el.dataset.dragging = "";
		try {
			el.setPointerCapture(g.pointer);
		} catch {
			// Кнопку уже отпустили.
		}
		popup?.hover.cancel?.();
	};
	const finish = (el: HTMLElement) => {
		const g = grab.current;
		if (g) clearTimeout(g.timer);
		grab.current = null;
		delete el.dataset.dragging;
	};

	const body = cue ? (
		// biome-ignore lint/a11y/noStaticElementInteractions: плашка — поверхность для мыши: слова, протяжка, перетаскивание; клавиши у Words EX свои.
		<div
			class="cue"
			data-testid="cue"
			data-plate={style?.plate}
			data-placed={style?.place ? "" : undefined}
			data-wide={style?.box?.w !== undefined ? "" : undefined}
			data-tall={style?.box?.h !== undefined ? "" : undefined}
			data-high={style?.place && style.place.y > HIGH ? "" : undefined}
			data-hint={hinted ? "" : undefined}
			style={cueStyle(style)}
			onPointerDown={(e) => {
				if (!look || e.button !== 0) return;
				const target = e.target as HTMLElement;
				if (target.closest(".pop")) return;
				const el = e.currentTarget;
				const root = el.getRootNode();
				const host = root instanceof ShadowRoot ? root.host : null;
				if (!host) return;
				const box = el.getBoundingClientRect();
				const frame = host.getBoundingClientRect();
				// Подсказка стоит над своим местом: под ней строка того, что звучит. Тащим место.
				const below = Number.parseFloat(getComputedStyle(el).marginBottom);
				const edge = (target.closest(".edge") as HTMLElement | null)?.dataset
					.edge as Grab["edge"];
				const g: Grab = {
					...(edge && { edge }),
					pointer: e.pointerId,
					x0: e.clientX,
					y0: e.clientY,
					onWord: Boolean(target.closest(".w")),
					held: false,
					active: false,
					cx: box.left + box.width / 2 - frame.left,
					bottom: frame.bottom - box.bottom - (below || 0),
					w: frame.width,
					h: frame.height,
					cw: box.width,
					ch: box.height,
				};
				grab.current = g;
				// За край — сразу размер, без порога сдвига.
				if (edge) begin(el);
				else if (g.onWord)
					g.timer = setTimeout(() => {
						g.held = true;
					}, HOLD_MS);
			}}
			onPointerMove={(e) => {
				zone?.move(e);
				const g = grab.current;
				if (!g || !look) return;
				if (!g.active) {
					const dx = Math.abs(e.clientX - g.x0);
					const dy = Math.abs(e.clientY - g.y0);
					if (Math.hypot(dx, dy) <= MOVE_PX) return;
					// С слова — протяжка по словам, не наша: не держали или повели вбок.
					if (g.onWord && (!g.held || dx >= dy * SIDEWAYS)) {
						clearTimeout(g.timer);
						grab.current = null;
						return;
					}
					begin(e.currentTarget);
				}
				const current = look.style.peek();
				if (g.edge) {
					const { box: _old, ...rest } = current;
					const box = resize(g, e);
					const next = box ? { ...rest, box } : rest;
					look.set(g.edge === "b" ? { ...next, place: lowered(g, box) } : next);
				} else look.set({ ...current, place: place(g, e) });
			}}
			onPointerUp={(e) => {
				const g = grab.current;
				if (g?.active) {
					finish(e.currentTarget);
					return;
				}
				if (g) finish(e.currentTarget);
				if (e.button === 0) popup?.hover.up?.(e.currentTarget);
			}}
			onPointerCancel={(e) => finish(e.currentTarget)}
			onPointerLeave={() => zone?.leave()}
			onDblClick={(e) => {
				if (!look || (e.target as HTMLElement).closest(".pop")) return;
				const current = look.style.peek();
				if (!current.place && !current.box) return;
				popup?.hover.cancel?.();
				look.set(withoutLayout(current));
			}}
			onContextMenu={(e) => {
				if (!look || !menu || (e.target as HTMLElement).closest(".pop")) return;
				e.preventDefault();
				e.stopPropagation();
				popup?.hover.cancel?.();
				// Меню — у края напротив плашки: правки видны, текст не закрыт.
				const x = look.style.peek().place?.x ?? 0.5;
				menu.value = {
					side: x > 0.6 ? "left" : "right",
					block: (e.target as HTMLElement).closest(".ru") ? "ru" : "cue",
				};
			}}
			ref={hold}
		>
			{look && (
				<>
					<div class="edge l" data-edge="l" data-testid="cue-edge-l" />
					<div class="edge r" data-edge="r" data-testid="cue-edge-r" />
					<div class="edge t" data-edge="t" data-testid="cue-edge-t" />
					<div class="edge b" data-edge="b" data-testid="cue-edge-b" />
				</>
			)}
			{popup && <WordPopup view={popup.view} on={popup.on} />}
			{/* Реплика и перевод — по своему языку, а не по языку интерфейса (30b). */}
			<div class="card">
				<div
					// У каждой фразы подсказки свой `words`: слова заводятся заново, а не со старым.
					key={hinted ? cue.id : undefined}
					class="lines"
					dir="auto"
					data-cue={hinted ? cue.id : undefined}
				>
					<CueLines
						text={cue.text}
						raw={raw?.value}
						hover={words?.hover}
						spoken={spoken}
						idioms={idioms.value}
						lit={words?.lit}
						marked={words?.marked}
						flashed={words?.flashed}
					/>
				</div>
				{view && (
					<div
						class="ru"
						data-testid="translation"
						data-look={view.look}
						dir="auto"
					>
						{view.progress === undefined ? (
							view.text
						) : (
							<>
								<span class="busy">{view.text}</span>
								<span class="pct" data-testid="translation-pct">
									{Math.floor(view.progress * 100)}%
								</span>
								<div
									class="bar"
									role="progressbar"
									aria-valuemin={0}
									aria-valuemax={100}
									aria-valuenow={Math.floor(view.progress * 100)}
								>
									<div
										class="fill"
										style={{ width: `${view.progress * 100}%` }}
									/>
								</div>
							</>
						)}
						{/* Запасной перевод — маленький значок, кто и почему — в своей подсказке:
					    `title` над плеером Netflix не показывается. */}
						{view.source && (
							<span class="src" data-testid="fallback">
								<CloudOff />
								<span class="tip" data-testid="fallback-tip">
									{view.source}
								</span>
							</span>
						)}
					</div>
				)}
			</div>
			{live && <Live key={live.cue.id} phrase={live} popup={popup} />}
		</div>
	) : null;
	const at = menu?.value;
	return (
		<>
			{body}
			{at && look && menu && (
				<StyleMenu
					key={at.side}
					at={at}
					look={look}
					onClose={() => {
						menu.value = null;
					}}
				/>
			)}
		</>
	);
}
