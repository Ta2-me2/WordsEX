import { t } from "../../i18n";
import type { PracticeRunner } from "../runner";

/** Крестик на слове. Только мышью: Tab в игре ходит по клеткам. Самого слова в нём нет. */
export function MuteWord({
	index,
	runner,
}: {
	index: number;
	runner: PracticeRunner;
}) {
	const text = t(
		"Not a word: skip it in this video",
		"Это не слово: не спрашивать в этом видео",
	);
	return (
		<button
			type="button"
			class="mute"
			tabIndex={-1}
			data-testid="practice-mute-word"
			title={text}
			aria-label={text}
			onClick={() => runner.muteWord(index)}
		>
			✕
		</button>
	);
}
