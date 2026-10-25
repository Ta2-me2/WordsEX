import type { Signal } from "@preact/signals";
import type { Cue } from "../cues";

export function Overlay({ shown }: { shown: Signal<Cue | null> }) {
	const cue = shown.value;
	return cue ? (
		<div class="cue" data-testid="cue">
			{cue.text}
		</div>
	) : null;
}
