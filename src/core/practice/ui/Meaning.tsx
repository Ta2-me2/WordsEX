import { lineView, type PracticeTranslation } from "../line";
import type { Phrase } from "../phrases";
import { TranslateAsk } from "./TranslateAsk";

/** Перевод фразы. Нет его — по «What It Means» видно почему. */
export function Meaning({
	phrase,
	asked,
	translation,
	onDone,
}: {
	phrase: Phrase;
	asked: boolean;
	translation: PracticeTranslation;
	onDone(): void;
}) {
	const view = lineView(phrase.cue.id, translation, asked);
	if (!view) return null;
	const { kind } = translation.status.value;
	// Пояснение субтитров зовёт нажать кнопку Words EX, а в игре её не видно.
	if (view.look === "note" && (kind === "confirm" || kind === "needs-download"))
		return <TranslateAsk translation={translation} onDone={onDone} />;
	return (
		<p
			class="ru"
			data-testid="practice-translation"
			data-look={view.look}
			dir="auto"
			title={view.source}
		>
			{view.text}
		</p>
	);
}
