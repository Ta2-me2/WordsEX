import type { Signal } from "@preact/signals";
import { t } from "../../i18n";
import type { Hint } from "../marking";
import type { Command, PracticeRunner } from "../runner";
import { soundsOf } from "../sounds";
import type { Boxes } from "./boxes";
import { type HelpItem, HelpMenu } from "./HelpMenu";
import { MarkedRow } from "./MarkedRow";
import { WordBox } from "./WordBox";

const showKey = () => (/Mac/i.test(navigator.platform) ? "⌘↩" : "Ctrl+↩");

/** Фраза: звучит проигрыш, пишется или проверена. */
export function PlayScreen({
	runner,
	hint,
	boxes,
	menu,
	onHelp,
}: {
	runner: PracticeRunner;
	hint: Hint;
	boxes: Boxes;
	menu: Signal<boolean>;
	onHelp(command: Command): void;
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
	const slower: HelpItem = {
		id: "slower",
		command: "slower",
		label: t("Slower", "Медленнее"),
		keys: "⇧↓",
	};
	const skipLine: HelpItem = {
		id: "mute-line",
		command: "muteLine",
		label: t("Skip line", "Убрать строку"),
		keys: "⇧↩",
		title: t(
			"Don't ask this line in this video",
			"Не спрашивать эту строку в этом видео",
		),
	};
	const help = (label: string, items: HelpItem[], title?: string) => (
		<HelpMenu
			open={menu}
			label={label}
			items={items}
			{...(title && { title })}
			onPick={onHelp}
		/>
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
				<footer class="quiet">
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
				<footer class="quiet">
					{again}
					{help("⋯", [slower, skipLine], t("More", "Ещё"))}
					{runner.passable.value &&
						button("right", "iWasRight", t("I was right", "Я прав"), {
							"aria-pressed": stage.forgiven,
						})}
					{button("next", "next", t("Next", "Дальше"), {
						...main,
						title: "↩",
					})}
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
			<footer class="quiet">
				{again}
				{help(t("Help", "Помощь"), [
					{
						id: "letter",
						command: "letter",
						label: t("A letter", "Буква"),
						keys: "↑",
					},
					{
						id: "word",
						command: "word",
						label: t("A word", "Слово"),
						keys: "⇧↑",
					},
					{
						id: "show",
						command: "showMe",
						label: t("Show me", "Показать"),
						keys: showKey(),
					},
					{ ...slower, apart: true },
					skipLine,
				])}
				{button("check", "check", t("Check", "Проверить"), {
					title: "↩",
					...main,
					disabled: blank,
				})}
			</footer>
		</>
	);
}
