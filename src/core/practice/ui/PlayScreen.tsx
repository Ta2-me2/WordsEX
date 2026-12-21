import type { Signal } from "@preact/signals";
import { t } from "../../i18n";
import { textDir } from "../../languages";
import type { PracticeTranslation } from "../line";
import type { Hint } from "../marking";
import type { Command, PracticeRunner } from "../runner";
import { soundsOf } from "../sounds";
import type { PracticeTalk, TalkCommand } from "../talk";
import type { Boxes } from "./boxes";
import { type HelpItem, HelpMenu } from "./HelpMenu";
import { MarkedRow } from "./MarkedRow";
import { Meaning } from "./Meaning";
import type { PracticePopup } from "./popup";
import { Talk } from "./Talk";
import { WordBox } from "./WordBox";

const onMac = () => /Mac/i.test(navigator.platform);
const showKey = () => (onMac() ? "⌘↩" : "Ctrl+↩");
const meaningKey = () => (onMac() ? "⌥↑" : "Alt+↑");
const askKey = () => (onMac() ? "⌥↓" : "Alt+↓");

/** Фраза: звучит проигрыш, пишется или проверена. */
export function PlayScreen({
	runner,
	hint,
	boxes,
	menu,
	translation,
	popup,
	talk,
	onHelp,
	onAnswered,
}: {
	runner: PracticeRunner;
	hint: Hint;
	boxes: Boxes;
	menu: Signal<boolean>;
	translation: PracticeTranslation;
	popup?: PracticePopup;
	talk: PracticeTalk;
	onHelp(command: Command | TalkCommand): void;
	/** Нажали кнопку вопроса о переводе: её под фокусом больше нет. */
	onAnswered(): void;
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
	const again = button("again", "again", t("Again ↓"));
	const slower: HelpItem = {
		id: "slower",
		command: "slower",
		label: t("Slower"),
		keys: "⇧↓",
	};
	const skipLine: HelpItem = {
		id: "mute-line",
		command: "muteLine",
		label: t("Skip line"),
		keys: "⇧↩",
		title: t("Don't ask this line in this video"),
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
			<p data-testid="practice-ad">{t("Ad. The game will go on after it")}</p>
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
						<p>{t("Listen…")}</p>
					)}
				</div>
				<footer class="quiet">
					{runner.skippable.value && button("skip", "skip", t("Skip ↩"))}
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

	if (stage.kind === "marked") {
		const aiItems: HelpItem[] = [
			...(talk.explainable.value
				? [
						{
							id: "explain",
							command: "explain" as const,
							label: t("Explain my mistakes"),
							keys: meaningKey(),
						},
					]
				: []),
			...(talk.askable.value
				? [
						{
							id: "question",
							command: "ask" as const,
							label: t("Ask about this line"),
							keys: askKey(),
						},
					]
				: []),
		];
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
						popup={popup}
						meaning={
							<Meaning
								phrase={phrase}
								asked={turn.meaning}
								translation={translation}
								onDone={onAnswered}
							/>
						}
					/>
					<Talk talk={talk} />
				</div>
				<footer class="quiet">
					{again}
					{help(
						"⋯",
						[...aiItems, { ...slower, apart: aiItems.length > 0 }, skipLine],
						t("More"),
					)}
					{runner.passable.value &&
						button("right", "iWasRight", t("I was right"), {
							"aria-pressed": stage.forgiven,
						})}
					{button("next", "next", t("Next"), {
						...main,
						title: "↩",
					})}
				</footer>
			</>
		);
	}

	const sounds = soundsOf(phrase.words, phrase.lang);
	const blank = turn.asked.every((i) => !(turn.boxes[i] ?? "").trim());
	return (
		<>
			<div class="body">
				<div class="words" dir={textDir(phrase.lang)}>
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
				{turn.meaning && (
					<Meaning
						phrase={phrase}
						asked
						translation={translation}
						onDone={onAnswered}
					/>
				)}
			</div>
			<footer class="quiet">
				{again}
				{help(t("Help"), [
					{
						id: "letter",
						command: "letter",
						label: t("A letter"),
						keys: "↑",
					},
					{
						id: "word",
						command: "word",
						label: t("A word"),
						keys: "⇧↑",
					},
					{
						id: "meaning",
						command: "meaning",
						label: t("What it means"),
						keys: meaningKey(),
					},
					{
						id: "show",
						command: "showMe",
						label: t("Show me"),
						keys: showKey(),
					},
					{ ...slower, apart: true },
					skipLine,
				])}
				{button("check", "check", t("Check"), {
					title: "↩",
					...main,
					disabled: blank,
				})}
			</footer>
		</>
	);
}
