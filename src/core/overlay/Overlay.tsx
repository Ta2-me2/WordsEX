import { type ReadonlySignal, type Signal, useComputed } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { type Cue, type Token, tokenize } from "../cues";
import type { TranslationView } from "../translation";
import { type PopupHandlers, type PopupView, WordPopup } from "./WordPopup";

/** Наведение на слова реплики (F5): по нему открывается попап. */
export interface WordHover {
	enter(i: number, el: HTMLElement): void;
	/** Клик по слову: объяснение реплики (F13). */
	click?(i: number, el: HTMLElement): void;
	leave(): void;
}

// Клик по субтитрам — объяснение реплики, а не пауза сайта: до плеера он не доходит. Без
// `preventDefault`: выделение мышью нужно этапу 16.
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

// Слово реплики. Ещё не сказанное (автосубтитры, этап 11c) приглушено: на смене подсветки
// перерисовывается только это слово, а не плашка.
function Word({
	token,
	hover,
	spoken,
}: {
	token: Token;
	hover?: WordHover;
	spoken?: ReadonlySignal<number | null>;
}) {
	const ahead = useComputed(() => {
		const n = spoken?.value;
		return n !== null && n !== undefined && token.i >= n;
	});
	return (
		<span
			class="w"
			data-i={token.i}
			data-ahead={ahead.value || undefined}
			onPointerEnter={(e) => hover?.enter(token.i, e.currentTarget)}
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
}: {
	text: string;
	hover?: WordHover;
	spoken?: ReadonlySignal<number | null>;
}) {
	const tokens = tokenize(text);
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
				let at = from;
				for (const token of tokens) {
					if (token.start < from || token.end > to) continue;
					if (token.start > at) parts.push(text.slice(at, token.start));
					// Ключ — номер токена: у компонента слова он не меняется, и подсветка не устаревает.
					parts.push(
						<Word key={token.i} token={token} hover={hover} spoken={spoken} />,
					);
					at = token.end;
				}
				if (at < to) parts.push(text.slice(at, to));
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
	popup,
	zone,
}: {
	shown: Signal<Cue | null>;
	/** Сколько слов показанной фразы уже сказано; `null` — подсветки нет. */
	spoken?: ReadonlySignal<number | null>;
	translation: ReadonlySignal<TranslationView | null>;
	zone?: CueZone;
	popup?: {
		view: ReadonlySignal<PopupView | null>;
		hover: WordHover;
		on: PopupHandlers;
	};
}) {
	const cue = shown.value;
	const view = translation.value;
	return cue ? (
		<div
			class="cue"
			data-testid="cue"
			onPointerMove={(e) => zone?.move(e)}
			onPointerLeave={() => zone?.leave()}
			ref={swallow}
		>
			{popup && <WordPopup view={popup.view} on={popup.on} />}
			<div class="lines">
				<CueLines text={cue.text} hover={popup?.hover} spoken={spoken} />
			</div>
			{view && (
				<div class="ru" data-testid="translation" data-look={view.look}>
					{view.text}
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
