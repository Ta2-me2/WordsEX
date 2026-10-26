import type { ReadonlySignal, Signal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { type Cue, tokenize } from "../cues";
import type { TranslationView } from "../translation";

// Строки реплики; слова — span с номером токена (F5): на них потом встанет попап.
function CueLines({ text }: { text: string }) {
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
						<span class="w" data-i={token.i}>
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

export function Overlay({
	shown,
	translation,
}: {
	shown: Signal<Cue | null>;
	translation: ReadonlySignal<TranslationView | null>;
}) {
	const cue = shown.value;
	const view = translation.value;
	return cue ? (
		<div class="cue" data-testid="cue">
			<div class="lines">
				<CueLines text={cue.text} />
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
