import type { PackState } from "../translate-runner";
import { costText } from "../translation";

type Asking = Extract<PackState, { kind: "confirm" }>;

/** «Перевести серию через Claude? ≈ 37 тыс. токенов, ≈ $0,02» (F4 «Подтверждение»). */
export const confirmText = (state: Asking) =>
	`Перевести серию через ${state.by}? ${costText(state.cost)}`;

export const CONFIRM_STYLE = `
.ask {
	position: absolute; top: 10%; left: 50%; transform: translateX(-50%); pointer-events: auto;
	display: flex; align-items: center; gap: 12px; max-width: 90%; padding: 10px 14px;
	border-radius: 8px; background: rgba(28, 28, 28, 0.94); color: #fff;
	font: 500 15px/1.3 system-ui, sans-serif; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.5);
}
.ask button { width: auto; padding: 6px 12px; background: rgba(255, 255, 255, 0.12); }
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
	);
}
