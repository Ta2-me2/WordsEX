import type { ReadonlySignal, Signal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { type Cue, tokenize } from "../cues";
import type { TranslationView } from "../translation";
import { type PopupHandlers, type PopupView, WordPopup } from "./WordPopup";

/** Наведение на слова реплики (F5): по нему открывается попап. */
export interface WordHover {
	enter(i: number, el: HTMLElement): void;
	leave(): void;
}

// Строки реплики; слова — span с номером токена (F5): на них встаёт попап.
function CueLines({ text, hover }: { text: string; hover?: WordHover }) {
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
					parts.push(
						<span
							class="w"
							data-i={token.i}
							onPointerEnter={(e) => hover?.enter(token.i, e.currentTarget)}
							onPointerLeave={() => hover?.leave()}
						>
							{token.text}
						</span>,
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
	translation,
	popup,
	zone,
}: {
	shown: Signal<Cue | null>;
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
		>
			{popup && <WordPopup view={popup.view} on={popup.on} />}
			<div class="lines">
				<CueLines text={cue.text} hover={popup?.hover} />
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
