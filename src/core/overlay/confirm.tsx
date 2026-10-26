import type { PackState } from "../translate-runner";
import { costText } from "../translation";

type Asking = Extract<PackState, { kind: "confirm" }>;

/** «Перевести серию через Claude? ≈ 37 тыс. токенов, ≈ $0,02» (F4 «Подтверждение»). */
export const confirmText = (state: Asking) =>
	`Перевести серию через ${state.by}? ${costText(state.cost)}`;

// Правый нижний угол над панелью плеера — там, где сайт показывает «Пропустить заставку»:
// уведомление, а не окно посреди кадра. Высоту над низом плеера задаёт платформа
// (`--words-ex-ask-bottom`): кнопки сайта стоят в пикселях от низа, а не в процентах.
export const CONFIRM_STYLE = `
.ask {
	position: absolute; right: 3%; bottom: var(--words-ex-ask-bottom, 20%); pointer-events: auto; z-index: 1;
	display: flex; flex-direction: column; gap: 10px; width: 320px; max-width: 60%;
	padding: 12px 14px; box-sizing: border-box;
	border-radius: 8px; background: rgba(28, 28, 28, 0.94); color: #fff;
	font: 500 15px/1.3 system-ui, sans-serif; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.5);
}
.ask .buttons { display: flex; gap: 8px; }
.ask button {
	width: auto; flex: 1; justify-content: center; padding: 6px 12px;
	background: rgba(255, 255, 255, 0.12);
}
.ask button:hover { background: rgba(255, 255, 255, 0.24); }
.ask button.yes { background: #e50914; }
.ask button.yes:hover { background: #f6121d; }`;

/**
 * Вопрос о платном переводе поверх плеера: появляется сам, когда расширение включили
 * на серии без перевода. «Да» — облачный провайдер, «нет» — бесплатный Chrome.
 */
export function ConfirmBar({
	state,
	onAnswer,
}: {
	state: Asking;
	onAnswer(yes: boolean): void;
}) {
	return (
		<div class="ask" role="alertdialog" data-testid="confirm">
			<span>{confirmText(state)}</span>
			<div class="buttons">
				<button
					type="button"
					class="yes"
					data-testid="confirm-yes"
					onClick={() => onAnswer(true)}
				>
					Да
				</button>
				<button
					type="button"
					data-testid="confirm-no"
					onClick={() => onAnswer(false)}
				>
					Нет, бесплатно
				</button>
			</div>
		</div>
	);
}
