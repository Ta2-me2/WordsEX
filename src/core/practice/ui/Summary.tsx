import type { ReadonlySignal } from "@preact/signals";
import { plural, t } from "../../i18n";
import type { PracticeRunner } from "../runner";
import type { Kind, Summary as Totals } from "../stats";

/** `40 s`, `7 min 40 s`, `1 h 3 min`. */
export function spentText(ms: number): string {
	const seconds = Math.round(ms / 1000);
	const minutes = Math.floor(seconds / 60);
	const h = t("h", "ч");
	const min = t("min", "мин");
	const s = t("s", "с");
	if (minutes >= 60)
		return `${Math.floor(minutes / 60)} ${h} ${minutes % 60} ${min}`;
	return minutes ? `${minutes} ${min} ${seconds % 60} ${s}` : `${seconds} ${s}`;
}

const linesText = (n: number) =>
	plural(n, ["line", "lines"], ["строка", "строки", "строк"]);

/** Итоги круга: точность, строки клипа по порядку и чем они кончились. */
export function Summary({
	totals,
	runner,
	best,
	onDone,
}: {
	totals: Totals;
	runner: PracticeRunner;
	best: ReadonlySignal<{ value: number; fresh: boolean } | null>;
	onDone(): void;
}) {
	const { phrases, accuracy, asked, correct, missed } = totals;
	const next = runner.nextLines.value;
	const phraseList = runner.deck.value?.phrases ?? [];
	const percent = (share: number) => `${Math.round(share * 100)}%`;
	const record = best.value;
	const total = (id: string, value: number | string, label: string) => (
		<div data-testid={`practice-total-${id}`}>
			<b>{value}</b> <span>{label}</span>
		</div>
	);
	const group = (kind: Kind, label: string) => (
		<div data-testid={`practice-total-${kind}`}>
			<i data-kind={kind} />
			<b>{totals[kind]}</b> {label}
		</div>
	);
	return (
		<>
			<div class="body">
				<div class="summary" data-testid="practice-summary">
					<div class="score" data-testid="practice-total-accuracy">
						<b>{phrases ? percent(accuracy) : "—"}</b>
						<span data-testid="practice-total-words">
							{t(
								`${correct} of ${asked} words right`,
								`${correct} из ${asked} слов верно`,
							)}
						</span>
						{record && (
							<em data-testid="practice-total-best">
								{record.fresh
									? t("New best for this video: ", "Новый рекорд видео: ")
									: t("Best for this video: ", "Рекорд видео: ")}
								{percent(record.value)}
							</em>
						)}
					</div>
					{phrases > 0 && (
						<div class="strip" data-testid="practice-strip">
							{totals.lines.map(({ index, kind }) => (
								<i
									key={index}
									data-kind={kind}
									title={phraseList[index]?.text.replace(/\n/g, " ")}
								/>
							))}
						</div>
					)}
					<div class="kinds">
						{group(
							"right",
							t(
								`${plural(totals.right, ["line", "lines"], ["", "", ""])} right`,
								"верно",
							),
						)}
						{group("help", t("with help", "с подсказкой"))}
						{group("wrong", t("with mistakes", "с ошибками"))}
					</div>
					<div class="figures">
						{total(
							"phrases",
							phrases,
							t(
								`${plural(phrases, ["line", "lines"], ["", "", ""])} written`,
								`${linesText(phrases)} написано`,
							),
						)}
						{total(
							"run",
							totals.bestRun,
							t(
								"in a row without mistakes or help",
								"подряд без ошибок и подсказок",
							),
						)}
						{total(
							"time",
							spentText(totals.ms),
							t("spent guessing words", "на угадывание слов"),
						)}
					</div>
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
						{t(
							`Practice ${missed.length} ${plural(missed.length, ["line", "lines"], ["", "", ""])} again`,
							`Повторить ${missed.length} ${plural(missed.length, ["", ""], ["строку", "строки", "строк"])}`,
						)}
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
