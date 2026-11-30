import { t } from "../../i18n";
import type { Hint } from "../marking";
import type { Command, PracticeRunner } from "../runner";
import { soundsOf } from "../sounds";
import type { Boxes } from "./boxes";
import { MarkedRow } from "./MarkedRow";
import { WordBox } from "./WordBox";

const showKey = () => (/Mac/i.test(navigator.platform) ? "⌘↩" : "Ctrl+↩");

/** Фраза: звучит проигрыш, пишется или проверена. */
export function PlayScreen({
	runner,
	hint,
	boxes,
}: {
	runner: PracticeRunner;
	hint: Hint;
	boxes: Boxes;
}) {
	const { stage } = runner.game.value;
	const deck = runner.deck.value;
	const button = (
		id: string,
		command: Command,
		label: string,
		props: object = {},
	) => (
		<button
			type="button"
			data-testid={`practice-${id}`}
			onClick={() => runner.send(command)}
			{...props}
		>
			{label}
		</button>
	);
	const again = button("again", "again", t("Again ↓", "Ещё раз ↓"));
	const slower = button("slower", "slower", t("Slower ⇧↓", "Медленнее ⇧↓"));
	const skipLine = button(
		"mute-line",
		"muteLine",
		t("Skip line ⇧↩", "Убрать строку ⇧↩"),
		{
			title: t(
				"Don't ask this line in this video",
				"Не спрашивать эту строку в этом видео",
			),
		},
	);
	const main = { class: "main" };

	if (stage.kind === "suspended")
		return (
			<p data-testid="practice-ad">
				{t(
					"Ad. The game will go on after it",
					"Реклама. Игра продолжится после неё",
				)}
			</p>
		);
	if (!deck) return null;
	if (stage.kind === "lead" || stage.kind === "passing")
		return (
			<>
				<div class="body">
					{stage.kind === "passing" ? (
						<p class="passing" data-testid="practice-passing">
							{deck.phrases[stage.index]?.text}
						</p>
					) : (
						<p>{t("Listen…", "Слушайте…")}</p>
					)}
				</div>
				<footer>
					{runner.skippable.value &&
						button("skip", "skip", t("Skip ↩", "Пропустить ↩"))}
				</footer>
			</>
		);
	if (
		stage.kind !== "phrase" &&
		stage.kind !== "typing" &&
		stage.kind !== "marked"
	)
		return null;
	const { turn } = stage;
	const phrase = deck.phrases[turn.index];
	if (!phrase) return null;

	if (stage.kind === "marked")
		return (
			<>
				<div class="body">
					<MarkedRow
						phrase={phrase}
						result={stage.result}
						runner={runner}
						revealed={turn.revealed}
						wordGiven={turn.wordGiven}
						forgiven={stage.forgiven}
					/>
				</div>
				<footer>
					{again}
					{slower}
					{skipLine}
					{runner.passable.value &&
						button("right", "iWasRight", t("I was right", "Я прав"), {
							"aria-pressed": stage.forgiven,
						})}
					{button("next", "next", t("Next ↩", "Дальше ↩"), main)}
				</footer>
			</>
		);

	const sounds = soundsOf(phrase.words);
	const blank = turn.asked.every((i) => !(turn.boxes[i] ?? "").trim());
	return (
		<>
			<div class="body">
				<div class="words">
					{phrase.words.map((word, i) =>
						turn.asked.includes(i) ? (
							<WordBox
								key={`${turn.index}:${i}`}
								index={i}
								word={word}
								turn={turn}
								hint={hint}
								boxes={boxes}
								runner={runner}
							/>
						) : (
							<div
								class={sounds.has(i) ? "word given sound" : "word given"}
								key={`${turn.index}:${i}`}
							>
								<span class="text">{word}</span>
							</div>
						),
					)}
				</div>
			</div>
			<footer>
				{again}
				{slower}
				{button("letter", "letter", t("A Letter ↑", "Буква ↑"))}
				{button("word", "word", t("A Word ⇧↑", "Слово ⇧↑"))}
				{button("show", "showMe", `${t("Show Me", "Показать")} ${showKey()}`)}
				{skipLine}
				{button("check", "check", t("Check ↩", "Проверить ↩"), {
					...main,
					disabled: blank,
				})}
			</footer>
		</>
	);
}
