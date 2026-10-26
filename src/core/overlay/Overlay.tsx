import type { Signal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { type Cue, tokenize } from "../cues";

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

export function Overlay({ shown }: { shown: Signal<Cue | null> }) {
	const cue = shown.value;
	return cue ? (
		<div class="cue" data-testid="cue">
			<CueLines text={cue.text} />
		</div>
	) : null;
}
