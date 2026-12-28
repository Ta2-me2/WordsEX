import type { ComponentChildren } from "preact";
import LOGO from "../../assets/logo-96.png?inline";
import { t } from "../../core/i18n";
import type { Key } from "../../core/keys";
import type { Mode } from "../../core/navigation";
import type { Ghost } from "./ghost";
import {
	AI_CUE,
	AI_WORD,
	CUES,
	DRAG_WORDS,
	SAVE_WORD,
	WORDS_CUE,
} from "./lines";
import type { Stage } from "./stage";

// Шаги знакомства (этап 37): одно задание за раз. Работают только его клавиши; нужное состояние
// задание возвращает само (`ready`), поэтому застрять нельзя.

export interface Task {
	id: string;
	/** Клавиши, которые сейчас работают. Задание с ними выполнено нажатием, если нет `check`. */
	keys?: readonly Key[];
	/** Какая из `keys` выполняет; нет — любая. */
	finish?: Key;
	icon(): ComponentChildren;
	title(): string;
	text(): string;
	done(): string;
	more?(): string;
	/** Дальше — только по кнопке. */
	button?(): string;
	/** Куда показывать. */
	at?(stage: Stage): Element | null;
	ring?: boolean;
	/** `side` — рядом с открытым окошком, `corner` — под значками расширений Chrome. */
	place?: "side" | "corner";
	/** Над субтитрами откроется окошко: место под него. */
	room?: boolean;
	demo?(ghost: Ghost, stage: Stage): Promise<void>;
	/** Вернуть состояние, нужное заданию; зовётся при начале и потом, пока оно не выполнено. */
	ready?(stage: Stage, first: boolean): void;
	/** Выполнено ли: спрашивается каждый кадр. */
	check?(stage: Stage): boolean;
}

export interface Step {
	title(): string;
	/** Нет заданий — отдельный экран: ключ Gemini. */
	tasks: readonly Task[];
	mode: Mode | "off";
	/** Показать переключатель режимов. */
	modes?: boolean;
	/** Остановить ролик на этой фразе. */
	cue?: number;
}

const svg = (path: ComponentChildren) => (
	<svg
		viewBox="0 0 24 24"
		aria-hidden="true"
		fill="none"
		stroke="currentColor"
		stroke-width="1.8"
		stroke-linecap="round"
		stroke-linejoin="round"
	>
		{path}
	</svg>
);
const Mouse = () => (
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M5 2.5v17l4.6-4.3 2.9 6.6 2.8-1.2-2.9-6.5 6.3-.5z"
			fill="currentColor"
		/>
	</svg>
);
const RightClick = () =>
	svg(
		<>
			<rect x="6" y="2.5" width="12" height="19" rx="6" />
			<path d="M12 2.5V10M6 10h12" />
			<path
				d="M12.8 3.3a5.3 5.3 0 0 1 4.4 5.9h-4.4z"
				fill="currentColor"
				stroke="none"
			/>
		</>,
	);
const Move = () =>
	svg(
		<path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3" />,
	);
const Wide = () =>
	svg(<path d="M4 5v14M20 5v14M8 12h8M10 9l-3 3 3 3M14 9l3 3-3 3" />);
const Puzzle = () => (
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			fill="currentColor"
			d="M20.5 11H19V7a2 2 0 0 0-2-2h-4V3.5a2.5 2.5 0 0 0-5 0V5H4a2 2 0 0 0-2 2v3.8h1.5a2.7 2.7 0 0 1 0 5.4H2V20a2 2 0 0 0 2 2h3.8v-1.5a2.7 2.7 0 0 1 5.4 0V22H17a2 2 0 0 0 2-2v-4h1.5a2.5 2.5 0 0 0 0-5z"
		/>
	</svg>
);
export const Check = () => svg(<path d="M5 12.5l4.5 4.5L19 7.5" />);

const Cap = ({
	code,
	children,
}: {
	code: Key;
	children: ComponentChildren;
}) => <kbd data-key={code}>{children}</kbd>;
const Logo = () => (
	<kbd>
		<img src={LOGO} alt="Words EX" />
	</kbd>
);
const Or = () => <i>{t("or")}</i>;
const Power = () => (
	<>
		<Logo />
		<Or />
		<Cap code="KeyE">E</Cap>
	</>
);

const icon = (stage: Stage) => stage.button;
const clickIcon = (ghost: Ghost, stage: Stage) => ghost.click(stage.button);
const translation = (stage: Stage) => stage.find(".ru");
const endOf = (cue: number) => CUES[cue]?.endMs ?? 0;
const startOf = (cue: number) => CUES[cue]?.startMs ?? 0;

const isMode = (mode: Mode) => (stage: Stage) =>
	stage.tab.enabled.peek() && stage.tab.mode.peek() === mode;

/** Позади должна быть договорённая фраза: ← и ↑ «на слух» показывают её. */
const spoken = (stage: Stage) => {
	stage.player.play();
	if (stage.player.currentMs() < endOf(1)) stage.player.jump(endOf(1) + 900);
};
/** Фраза с текстом на экране: её оставило прошлое задание, а если ушла — открыть снова. */
const peeking = (stage: Stage) => {
	if (stage.shown() !== null) return;
	spoken(stage);
	stage.press("ArrowLeft");
};

export const STEPS: readonly Step[] = [
	{
		title: () => t("Watch with subtitles"),
		mode: "off",
		modes: true,
		tasks: [
			{
				id: "always",
				keys: ["KeyE"],
				icon: Power,
				title: () => t("Turn on Words EX"),
				text: () => t("With the icon or the E key"),
				done: () => t("This is the “Always” mode"),
				more: () => t("Subtitles stay on the screen"),
				at: icon,
				ring: true,
				demo: clickIcon,
				check: isMode("always"),
			},
			{
				id: "walk",
				keys: ["ArrowLeft", "ArrowRight"],
				icon: () => (
					<>
						<Cap code="ArrowLeft">←</Cap>
						<Cap code="ArrowRight">→</Cap>
					</>
				),
				title: () => t("Move between phrases"),
				text: () => t("Back and forward"),
				done: () => t("The video just keeps playing"),
			},
			{
				id: "again",
				keys: ["ArrowDown"],
				icon: () => <Cap code="ArrowDown">↓</Cap>,
				title: () => t("Repeat this phrase"),
				text: () => t("It plays from the beginning"),
				done: () => t("As many times as you like"),
			},
			{
				id: "blur",
				keys: ["ArrowUp"],
				icon: () => (
					<>
						<Cap code="ArrowUp">↑</Cap>
						<Or />
						<Mouse />
					</>
				),
				title: () => t("Open the translation"),
				text: () => t("Press ↑ or point at it with the mouse"),
				done: () => t("It is blurred so that you try to understand first"),
				at: translation,
				ring: true,
				demo: (ghost, stage) => ghost.hover(translation(stage)),
				// Ролик стоит: прочитать перевод успеет каждый.
				ready: (stage) => stage.player.pause(),
				check: (stage) => {
					const ru = translation(stage);
					return ru?.dataset.look === "open" || Boolean(ru?.matches(":hover"));
				},
			},
		],
	},
	{
		title: () => t("Translate and save words"),
		mode: "always",
		modes: true,
		cue: WORDS_CUE,
		tasks: [
			{
				id: "plus",
				icon: Mouse,
				title: () => t("Point at a word and press +"),
				text: () => t("The word is saved with its phrase"),
				done: () => t("Saved. Now it is green in other videos too"),
				at: (stage) => stage.word(SAVE_WORD),
				room: true,
				demo: (ghost, stage) => ghost.hover(stage.word(SAVE_WORD)),
				check: (stage) => stage.collection.saved.peek().length > 0,
			},
			{
				id: "phrase",
				icon: Mouse,
				title: () => t("Drag across several words"),
				text: () => t("Press the first one and move to the last"),
				done: () => t("They are translated together"),
				at: (stage) => stage.word(DRAG_WORDS[1]),
				room: true,
				demo: (ghost, stage) =>
					ghost.across(stage.words().slice(DRAG_WORDS[0], DRAG_WORDS[1] + 1)),
				check: (stage) => stage.find(".pop[data-phrase]") !== null,
			},
		],
	},
	{
		title: () => t("Now by ear"),
		mode: "always",
		modes: true,
		tasks: [
			{
				id: "hear",
				keys: ["KeyE"],
				icon: Power,
				title: () => t("Turn on the second mode"),
				text: () => t("With the same icon or E"),
				done: () => t("This is the “By ear” mode"),
				more: () =>
					t(
						"The subtitles are hidden on purpose. Watch and listen, and open the text only when you didn’t catch something.",
					),
				button: () => t("Got it"),
				at: icon,
				ring: true,
				demo: clickIcon,
				check: isMode("hear"),
			},
			{
				id: "back",
				keys: ["ArrowLeft"],
				icon: () => <Cap code="ArrowLeft">←</Cap>,
				title: () => t("Didn’t catch it? Bring the phrase back"),
				text: () => t("It plays again, now with the text"),
				done: () => t("It pauses at the end so that you can read"),
				ready: spoken,
			},
			{
				id: "tr",
				keys: ["ArrowUp"],
				icon: () => <Cap code="ArrowUp">↑</Cap>,
				title: () => t("Show its translation"),
				text: () => t("Press again to hide it"),
				done: () => t("Here is the translation"),
				ready: peeking,
			},
			{
				id: "go",
				keys: ["Space", "ShiftRight"],
				icon: () => <Cap code="Space">{t("Space|key")}</Cap>,
				title: () => t("Keep watching"),
				text: () => t("The right Shift works too"),
				done: () => t("The text is hidden again, and you are listening"),
				ready: peeking,
			},
		],
	},
	{
		title: () => t("By ear, without stopping the video"),
		mode: "hear",
		modes: true,
		tasks: [
			{
				id: "up",
				keys: ["ArrowUp"],
				icon: () => <Cap code="ArrowUp">↑</Cap>,
				title: () => t("What did they say?"),
				text: () => t("The video keeps playing, nothing is rewound"),
				done: () =>
					t("The last phrase is on top, what is being said now is below"),
				ready: spoken,
			},
			{
				id: "down",
				keys: ["ArrowUp", "ArrowDown"],
				finish: "ArrowDown",
				icon: () => <Cap code="ArrowDown">↓</Cap>,
				title: () => t("Go to what is being said now"),
				text: () => t("With the translation right away"),
				done: () => t("You are back with the video"),
				ready: (stage) => {
					if (stage.shown() === "hint") return;
					spoken(stage);
					stage.press("ArrowUp");
				},
			},
			{
				id: "skip",
				keys: ["Comma", "Period"],
				icon: () => (
					<>
						<Cap code="Comma">&lt;</Cap>
						<Cap code="Period">&gt;</Cap>
					</>
				),
				title: () => t("Jump 5 seconds"),
				text: () => t("Back and forward, in any mode"),
				done: () => t("These keys are next to the right Shift"),
			},
		],
	},
	{
		title: () => t("Switch modes whenever you like"),
		mode: "hear",
		modes: true,
		tasks: [
			{
				id: "off",
				keys: ["KeyE"],
				icon: Power,
				title: () => t("Turn Words EX off"),
				text: () => t("One more press"),
				done: () => t("The video plays as usual"),
				at: icon,
				ring: true,
				demo: clickIcon,
				check: (stage) => !stage.tab.enabled.peek(),
			},
			{
				id: "on",
				keys: ["KeyE"],
				icon: Power,
				title: () => t("And on again"),
				text: () => t("The modes go in a circle"),
				done: () => t("The icon works for all videos, E only for this one"),
				button: () => t("Next"),
				at: icon,
				ring: true,
				demo: clickIcon,
				check: isMode("always"),
			},
		],
	},
	{
		title: () => t("Ask AI about any word"),
		mode: "always",
		cue: AI_CUE,
		tasks: [
			{
				id: "ai",
				icon: Mouse,
				title: () => t("Click a word"),
				text: () => t("AI explains what it means right here"),
				done: () => t("This is a sample answer"),
				at: (stage) => stage.word(AI_WORD),
				room: true,
				demo: (ghost, stage) => ghost.click(stage.word(AI_WORD)),
				check: (stage) => stage.find("[data-testid=explanation-text]") !== null,
			},
			{
				id: "ask",
				icon: Mouse,
				title: () => t("Click the answer"),
				text: () => t("Ask your own question, Enter sends it"),
				done: () => t("Real answers come with a key"),
				button: () => t("Connect AI"),
				place: "side",
				at: (stage) => stage.find("[data-testid=explanation-text]"),
				demo: (ghost, stage) =>
					stage.find("[data-testid=chat-input]")
						? Promise.resolve()
						: ghost.click(stage.find("[data-testid=explanation-text]")),
				ready: (stage) => {
					if (!stage.find("[data-testid=explanation]")) stage.openWord(AI_WORD);
				},
				check: (stage) => stage.answered.peek() > 0,
			},
		],
	},
	{ title: () => t("Connect AI for free"), mode: "always", tasks: [] },
	{
		title: () => t("Make the subtitles yours"),
		mode: "always",
		cue: WORDS_CUE,
		tasks: [
			{
				id: "menu",
				icon: RightClick,
				title: () => t("Right-click the subtitles"),
				text: () => t("On a trackpad, use two fingers"),
				done: () => t("The menu is open"),
				at: (stage) => stage.word(SAVE_WORD),
				demo: (ghost, stage) => ghost.click(stage.word(SAVE_WORD), true),
				check: (stage) => stage.find("[data-testid=style-menu]") !== null,
			},
			{
				id: "tune",
				icon: Mouse,
				title: () => t("Change the size, color or background"),
				text: () => t("You see it at once"),
				done: () => t("It is remembered for all videos"),
				button: () => t("Next"),
				place: "side",
				at: (stage) => stage.find("[data-testid=style-menu]"),
				ready: (stage, first) => {
					if (first) styleAt = looks(stage);
					if (!stage.find("[data-testid=style-menu]")) stage.openMenu();
				},
				check: (stage) => looks(stage) !== styleAt,
			},
			{
				id: "move",
				icon: Move,
				title: () => t("Drag the subtitles"),
				text: () => t("Hold the translation and move it"),
				done: () => t("A double click puts them back"),
				at: translation,
				demo: (ghost, stage) =>
					ghost.haul(translation(stage), 0, -110, stage.cue()),
				ready: (stage, first) => {
					if (stage.find("[data-testid=style-menu]")) stage.closeAll();
					if (first) placeAt = JSON.stringify(stage.look.style.peek().place);
				},
				// Отпустили — тогда и готово: подсказка не прыгает, пока плашку ещё ведут.
				check: (stage) =>
					!stage.find(".cue[data-dragging]") &&
					JSON.stringify(stage.look.style.peek().place) !== placeAt,
			},
			{
				id: "edge",
				icon: Wide,
				title: () => t("Pull the edge"),
				text: () => t("Wider or narrower"),
				done: () => t("The width is remembered too"),
				at: (stage) => stage.find(".edge.r"),
				demo: (ghost, stage) =>
					ghost.haul(stage.find(".edge.r"), 60, 0, stage.cue()),
				ready: (stage, first) => {
					if (first) widthAt = stage.look.style.peek().box?.w;
				},
				check: (stage) =>
					!stage.find(".cue[data-dragging]") &&
					stage.look.style.peek().box?.w !== widthAt,
			},
		],
	},
	{
		title: () => t("The rest is in the side panel"),
		mode: "always",
		tasks: [
			{
				id: "panel",
				icon: () => (
					<>
						<kbd>
							<Puzzle />
						</kbd>
						<Logo />
					</>
				),
				title: () => t("Click the puzzle, then Words EX"),
				text: () => t("They are at the top of the Chrome window"),
				done: () => t("The panel is open"),
				place: "corner",
			},
			{
				id: "settings",
				icon: Mouse,
				title: () => t("Open “{name}” in the panel", { name: t("Settings") }),
				text: () => t("Language, translation, subtitles, sites"),
				done: () => t("Everything else is here"),
				button: () => t("Finish"),
				place: "corner",
			},
		],
	},
];

export const KEY_STEP = STEPS.findIndex((step) => step.tasks.length === 0);

/** Ролик на паузе в начале фразы шага: слова уже на экране. */
export const cueMs = (cue: number) => startOf(cue) + 900;

// Каким был вид в начале задания: выполнено — когда он сменился.
let styleAt = "";
let placeAt: string | undefined;
let widthAt: number | undefined;
/** Размер, шрифт, цвет и фон — без места и ширины. */
const looks = (stage: Stage) => {
	const { cue, ru, plate } = stage.look.style.peek();
	return JSON.stringify([cue, ru, plate]);
};
