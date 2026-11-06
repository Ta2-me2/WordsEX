import { type ReadonlySignal, type Signal, useComputed } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { type Cue, type Token, tokenize } from "../cues";
import { idiomSegments } from "../idioms";
import type { Idiom, TranslationView } from "../translation";
import { type PopupHandlers, type PopupView, WordPopup } from "./WordPopup";

/** Наведение на слова реплики (F5): по нему открывается попап. */
export interface WordHover {
	/** `pressed` — левая кнопка зажата: идёт протяжка, а не наведение. */
	enter(i: number, el: HTMLElement, pressed?: boolean): void;
	/** Нажатие на слове: может начаться выделение (этап 16). */
	down?(i: number): void;
	/** Отпустили на плашке мимо слов: конец выделения. */
	up?(cue: HTMLElement): void;
	/** Отпустили на слове: клик по нему (объяснение реплики, F13) или конец выделения. */
	click?(i: number, el: HTMLElement): void;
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
	/** Слово входит в идиому: подчёркнуто пунктиром (этап 16). */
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
				hover?.enter(token.i, e.currentTarget, (e.buttons & 1) === 1)
			}
			onPointerUp={(e) => hover?.click?.(token.i, e.currentTarget)}
			onPointerLeave={() => hover?.leave()}
		>
			{token.text}
		</span>
	);
}

// Строки реплики; слова — span с номером токена (F5): на них встаёт попап.
function CueLines({
	text,
	hover,
	spoken,
	idioms,
	lit,
	marked,
	flashed,
}: {
	text: string;
	hover?: WordHover;
	spoken?: ReadonlySignal<number | null>;
	idioms: readonly Idiom[];
	lit?: ReadonlySignal<ReadonlySet<number>>;
	marked?: ReadonlySignal<ReadonlySet<number>>;
	flashed?: ReadonlySignal<ReadonlySet<number>>;
}) {
	const tokens = tokenize(text);
	const segs = idiomSegments(text, idioms);
	// Отрезок идиомы, в который целиком попадает `[s, e)`; нет — -1.
	const segOf = (s: number, e: number) =>
		segs.findIndex((g) => g.start <= s && e <= g.end);
	const lines = text.split("\n");
	const dialogue = lines.length > 1;
	let offset = 0;
	return (
		<>
			{lines.map((line) => {
				const from = offset;
				const to = from + line.length;
				offset = to + 1;
				const parts: ComponentChildren[] = dialogue ? ["– "] : [];
				// Слова отрезка идиомы и пробелы между ними — в одной подложке (этап 16): без зазоров
				// и скруглений на стыках слов.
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
				let at = from;
				let last: Token | undefined;
				for (const token of tokens) {
					if (token.start < from || token.end > to) continue;
					const seg = segOf(token.start, token.end);
					gap(at, token.start, last, token);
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
				gap(at, to, last);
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

/** Мышь на плашке субтитров или в попапе (С2 п. 2): по ней ставится пауза при наведении. */
export interface CueZone {
	move(event: PointerEvent): void;
	leave(): void;
}

export function Overlay({
	shown,
	spoken,
	translation,
	idioms,
	popup,
	zone,
}: {
	shown: Signal<Cue | null>;
	/** Сколько слов показанной фразы уже сказано; `null` — подсветки нет. */
	spoken?: ReadonlySignal<number | null>;
	translation: ReadonlySignal<TranslationView | null>;
	/** Идиомы показанной реплики (F2): подчёркнуты при любом способе показа перевода. */
	idioms: ReadonlySignal<readonly Idiom[]>;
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
	};
}) {
	const cue = shown.value;
	const view = translation.value;
	return cue ? (
		<div
			class="cue"
			data-testid="cue"
			onPointerMove={(e) => zone?.move(e)}
			onPointerUp={(e) => popup?.hover.up?.(e.currentTarget)}
			onPointerLeave={() => zone?.leave()}
			ref={swallow}
		>
			{popup && <WordPopup view={popup.view} on={popup.on} />}
			<div class="lines">
				<CueLines
					text={cue.text}
					hover={popup?.hover}
					spoken={spoken}
					idioms={idioms.value}
					lit={popup?.lit}
					marked={popup?.marked}
					flashed={popup?.flashed}
				/>
			</div>
			{view && (
				<div class="ru" data-testid="translation" data-look={view.look}>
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
	) : null;
}
