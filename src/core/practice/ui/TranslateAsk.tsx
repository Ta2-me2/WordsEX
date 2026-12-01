import { t } from "../../i18n";
import { confirmText } from "../../overlay/confirm";
import { packText } from "../../overlay/power";
import type { PracticeTranslation } from "../line";

/** Почему перевода нет и что с этим сделать: вопрос о цене, языковой пакет, ключ. */
export function TranslateAsk({
	translation,
	onDone,
}: {
	translation: PracticeTranslation;
	onDone(): void;
}) {
	const state = translation.status.value;
	const button = (id: string, label: string, act: () => void) => (
		<button
			type="button"
			data-testid={`practice-ask-${id}`}
			onClick={() => {
				act();
				onDone();
			}}
		>
			{label}
		</button>
	);
	switch (state.kind) {
		case "confirm":
			return (
				<div class="ask" data-testid="practice-ask">
					<span>{confirmText(state)}</span>
					{button("yes", t("Yes", "Да"), () => translation.answer(true))}
					{!state.noFree &&
						button("no", t("No, free", "Нет, бесплатно"), () =>
							translation.answer(false),
						)}
				</div>
			);
		case "needs-download":
			return (
				<div class="ask" data-testid="practice-ask">
					<span>{packText(state)}</span>
					{button("download", t("Download", "Скачать"), () =>
						translation.gesture(),
					)}
				</div>
			);
		case "checking":
		case "ready":
			return null;
		default:
			return (
				<p class="note" data-testid="practice-ask-note">
					{packText(state)}
				</p>
			);
	}
}
