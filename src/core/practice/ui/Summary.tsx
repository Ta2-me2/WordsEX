import type { ReadonlySignal } from "@preact/signals";
import { plural, t } from "../../i18n";
import type { PracticeRunner } from "../runner";
import type { Kind, Summary as Totals } from "../stats";

/** `40 s`, `7 min 40 s`, `1 h 3 min`. */
export function spentText(ms: number): string {
	const seconds = Math.round(ms / 1000);
	const minutes = Math.floor(seconds / 60);
	const h = t("h");
	const min = t("min");
	const s = t("s");
	if (minutes >= 60)
		return `${Math.floor(minutes / 60)} ${h} ${minutes % 60} ${min}`;
	return minutes ? `${minutes} ${min} ${seconds % 60} ${s}` : `${seconds} ${s}`;
}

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
							{t("{correct} of {asked} words right", { correct, asked })}
						</span>
						{record && (
							<em data-testid="practice-total-best">
								{record.fresh
									? t("New best for this video: ")
									: t("Best for this video: ")}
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
						{group("right", plural(totals.right, "line right", "lines right"))}
						{group("help", t("with help"))}
						{group("wrong", t("with mistakes"))}
					</div>
					<div class="figures">
						{total(
							"phrases",
							phrases,
							plural(phrases, "line written", "lines written"),
						)}
						{total(
							"run",
							totals.bestRun,
							t("in a row without mistakes or help"),
						)}
						{total("time", spentText(totals.ms), t("spent guessing words"))}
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
						{plural(
							missed.length,
							"Practice {n} line again",
							"Practice {n} lines again",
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
						{t("Next|round")} {next}
					</button>
				)}
				<button
					type="button"
					class={missed.length || next ? undefined : "main"}
					data-testid="practice-done"
					onClick={onDone}
				>
					{t("Done")}
				</button>
			</footer>
		</>
	);
}
