import { t } from "../../i18n";
import type { PracticeRunner } from "../runner";
import type { Summary as Totals } from "../stats";

export function Summary({
	totals,
	runner,
	onDone,
}: {
	totals: Totals;
	runner: PracticeRunner;
	onDone(): void;
}) {
	const { phrases, accuracy, perfect, bestRun, missed } = totals;
	const next = runner.nextLines.value;
	const tile = (id: string, label: string, value: number | string) => (
		<div class="tile" data-testid={`practice-total-${id}`}>
			<b>{value}</b>
			<span>{label}</span>
		</div>
	);
	return (
		<>
			<div class="body">
				<div class="tiles" data-testid="practice-summary">
					{tile("phrases", t("Phrases", "Фраз"), phrases)}
					{tile(
						"accuracy",
						t("Accurate", "Точность"),
						phrases ? `${Math.round(accuracy * 100)}%` : "—",
					)}
					{tile("perfect", t("Every word", "Без ошибок"), perfect)}
					{tile("run", t("Best run", "Лучшая серия"), bestRun)}
					{tile("missed", t("Missed", "С ошибками"), missed.length)}
				</div>
			</div>
			<footer>
				{missed.length > 0 && (
					<button
						type="button"
						class="main"
						data-testid="practice-missed"
						onClick={() => runner.send("practiceMissed")}
					>
						{t("Practice missed", "Повторить ошибки")} · {missed.length}
					</button>
				)}
				{next > 0 && (
					<button
						type="button"
						class={missed.length ? undefined : "main"}
						data-testid="practice-next-round"
						onClick={() => runner.send("nextRound")}
					>
						{t("Next", "Следующие")} {next}
					</button>
				)}
				<button
					type="button"
					class={missed.length || next ? undefined : "main"}
					data-testid="practice-done"
					onClick={onDone}
				>
					{t("Done", "Готово")}
				</button>
			</footer>
		</>
	);
}
