import {
	computed,
	type ReadonlySignal,
	type Signal,
	signal,
} from "@preact/signals";
import { useLayoutEffect, useRef } from "preact/hooks";
import type { Subtitles } from "../../episode-status";
import { t } from "../../i18n";
import { askedCount } from "../deck";
import type { Deck, Game, Turn } from "../game";
import type { PracticeTranslation } from "../line";
import { type Resume, resumeOf } from "../memory";
import type { PracticeProgress } from "../progress";
import {
	activeStage,
	type Command,
	HERE_MIN_MS,
	type PracticeRunner,
} from "../runner";
import type { PracticeSettingsControl } from "../settings";
import { partOf, resumeShare, shareOf } from "../share";
import { type Muted, NO_MUTED } from "../sounds";
import type { PracticeAi, PracticeTalk, TalkCommand } from "../talk";
import { type Boxes, createBoxes } from "./boxes";
import { type KeyContext, keyAction, screenOf } from "./keys";
import { PlayScreen } from "./PlayScreen";
import type { PracticePopup } from "./popup";
import { StartScreen } from "./StartScreen";
import { Summary } from "./Summary";

export interface PracticePanelDeps {
	title: string;
	subtitles: ReadonlySignal<Subtitles>;
	asr: boolean;
	speechLang?: string;
	/** Колода по субтитрам и настройкам сейчас; `fromMs` — с этого места. */
	deck(muted: Muted, fromMs?: number): Deck;
	settings: PracticeSettingsControl;
	runner: PracticeRunner;
	progress: PracticeProgress;
	translation: PracticeTranslation;
	/** Попап слов проверенной фразы; один на вкладку. */
	popup?: PracticePopup;
	/** ИИ для объяснения ошибок и вопросов о фразе (Д6). */
	ai?: PracticeAi;
	blur: Signal<boolean>;
	onStop(): void;
}

function turnOf(game: Game): Turn | null {
	const stage = activeStage(game);
	return "turn" in stage ? stage.turn : null;
}

function progressText(game: Game, deck: Deck | null): string {
	const stage = activeStage(game);
	if (!deck || stage.kind === "start" || stage.kind === "finished") return "";
	if (game.mode === "missed") {
		const k = game.answers.length + 1;
		const n = game.answers.length + game.queue.length;
		return t("Missed {k} of {n}", { k, n });
	}
	const i = "turn" in stage ? stage.turn.index : stage.target;
	const n = deck.phrases.length;
	const phrase = t("Phrase {k} of {n}", { k: i + 1, n });
	const rounds = deck.rounds.length;
	if (rounds < 2) return phrase;
	const k = game.round + 1;
	return `${t("Round {k} of {rounds}", { k, rounds })} · ${phrase}`;
}

/** Место выбрали сами: раньше секунды — всё равно начало. */
const MOVED_MIN_MS = 1000;

/** Общее у панели и её слушателей: клавиши и фокус живут вне Preact. */
export interface PanelControl {
	deps: PracticePanelDeps;
	boxes: Boxes;
	/** Меню помощи открыто. */
	menu: Signal<boolean>;
	asked: ReadonlySignal<number>;
	canBegin: ReadonlySignal<boolean>;
	/** Место, с которого можно начать; незачем — `null`. */
	here: ReadonlySignal<number | null>;
	/** Прошлый проход; нет — `null`. */
	resume: ReadonlySignal<Resume | null>;
	/** Без `how` — как по Return: продолжить, нечего — начать. */
	begin(how?: "start" | "here" | "continue"): void;
	/** Разговор о проверенной фразе. */
	talk: PracticeTalk;
	/** Пункт помощи или вопрос ИИ. */
	pick(command: Command | TalkCommand): void;
	focus(): void;
	onKey(event: KeyboardEvent): void;
	onMouseDown(event: MouseEvent): void;
}

export function createPanelControl(
	deps: PracticePanelDeps,
	root: HTMLElement,
	talk: PracticeTalk,
): PanelControl {
	const { runner, settings, subtitles, progress } = deps;
	const boxes = createBoxes();
	const menu = signal(false);
	const muted = () => progress.row.value?.muted ?? NO_MUTED;
	const asked = computed(() => {
		const { repeats } = settings.value.value;
		return subtitles.value.kind === "track"
			? askedCount(deps.deck(muted()).phrases, repeats, muted())
			: 0;
	});
	const canBegin = computed(
		() => asked.value > 0 && !runner.ad.value && progress.ready.value,
	);
	const hereMs = computed(() => {
		const ms = runner.place.value;
		// Колода читает их без подписки.
		void settings.value.value;
		void subtitles.value;
		if (
			!canBegin.value ||
			ms < (runner.moved.value ? MOVED_MIN_MS : HERE_MIN_MS)
		)
			return null;
		return deps.deck(muted(), ms).rounds.length ? ms : null;
	});
	const resume = computed(() => {
		void settings.value.value;
		void subtitles.value;
		return canBegin.value
			? resumeOf(progress.row.value, deps.deck(muted()))
			: null;
	});
	const begin: PanelControl["begin"] = (how) => {
		if (!canBegin.peek()) return;
		const saved = resume.peek();
		const here = runner.moved.peek() && hereMs.peek() !== null;
		const pick = how ?? (here ? "here" : saved ? "continue" : "start");
		if (pick === "continue") {
			if (!saved) return;
			progress.begin(saved.totals, false);
			runner.resume(saved);
			return;
		}
		progress.begin({ full: pick !== "here", asked: 0, correct: 0 }, true);
		if (pick === "here")
			runner.begin(deps.deck(muted(), runner.refreshPlace()), "here");
		else runner.begin(deps.deck(muted()));
	};
	const screen = () => screenOf(runner.game.peek());

	const focus = () => {
		// После рекламы — в ту же клетку, у новой фразы — в первую.
		const now = screen();
		if (now !== "write" && now !== "ad") boxes.clear();
		const turn = screen() === "write" ? turnOf(runner.game.peek()) : null;
		const box =
			turn &&
			(turn.asked.find((i) => i === boxes.active) ??
				turn.asked.find((i) => !(turn.boxes[i] ?? "").trim()) ??
				turn.asked[0]);
		if (typeof box === "number" && boxes.focus(box, "end")) return;
		// Не на «Stop»: Пробел закрыл бы игру.
		root.focus({ preventScroll: true });
	};

	const contextOf = (event: KeyboardEvent): KeyContext => {
		const { target } = event;
		const game = runner.game.peek();
		const field = target instanceof HTMLTextAreaElement ? target : null;
		const button = target instanceof Element && target.closest("button");
		const { selectionStart: from = 0, selectionEnd: to = 0 } = field ?? {};
		return {
			screen: screen(),
			target: field ? "box" : button ? "button" : "other",
			...(field && {
				box: {
					last: turnOf(game)?.asked.at(-1) === Number(field.dataset.index),
					empty: !field.value.trim(),
					caretStart: from === to && from === 0,
					caretEnd: from === to && to === field.value.length,
				},
			}),
			skippable: runner.skippable.peek(),
			canBegin: canBegin.peek(),
			missed:
				game.stage.kind === "finished" && game.stage.summary.missed.length > 0,
			nextRound: runner.nextLines.peek() > 0,
			outro: runner.outro.peek(),
			talk: talk.ready.peek(),
		};
	};

	const pick = (command: Command | TalkCommand) => {
		if (command === "explain") talk.explain();
		else if (command === "ask") talk.on.openChat();
		else runner.send(command);
	};

	const move = (from: number, by: 1 | -1, caret: "start" | "end") => {
		const asked = turnOf(runner.game.peek())?.asked ?? [];
		const to = asked[asked.indexOf(from) + by];
		if (to !== undefined) boxes.focus(to, caret);
	};

	return {
		deps,
		boxes,
		menu,
		asked,
		canBegin,
		here: hereMs,
		resume,
		begin,
		talk,
		pick,
		focus,
		onKey(event) {
			const ctx = contextOf(event);
			// Клавиши делают то же без меню.
			if (ctx.target !== "button") menu.value = false;
			const action = keyAction(event, ctx);
			if (!action) {
				// Фокус ушёл с клеток: переводим его сразу, и буква попадёт в клетку сама.
				const letter =
					event.key.length === 1 &&
					!event.isComposing &&
					!event.ctrlKey &&
					!event.metaKey &&
					!event.altKey;
				if (ctx.screen === "write" && ctx.target === "other" && letter) focus();
				return;
			}
			event.preventDefault();
			if (action.type === "command") runner.send(action.command);
			else if (action.type === "talk") pick(action.command);
			else if (action.type === "begin") begin();
			else if (action.type === "done") {
				// Выход снимет защиту посреди этого нажатия.
				event.stopPropagation();
				deps.onStop();
			} else if (action.type === "box") {
				const field = event.target as HTMLTextAreaElement;
				move(
					Number(field.dataset.index),
					action.to === "next" ? 1 : -1,
					action.caret,
				);
			}
		},
		onMouseDown(event) {
			const { target } = event;
			if (!(target instanceof Element)) return;
			if (!target.closest(".help")) menu.value = false;
			const field = target.closest("textarea");
			// Нажатие кнопки и пустого места клетку не бросает.
			if (!target.closest("button") && (screen() !== "write" || field)) return;
			event.preventDefault();
			const tree = root.getRootNode();
			if (!(tree instanceof ShadowRoot) || !tree.activeElement) focus();
		},
	};
}

/** Панель игры под видео (F16). */
export function Panel({ control }: { control: PanelControl }) {
	const {
		deps,
		boxes,
		menu,
		asked,
		canBegin,
		here,
		resume,
		begin,
		focus,
		talk,
		pick,
	} = control;
	const { title, runner, settings, progress, translation, blur, onStop } = deps;
	const game = runner.game.value;
	const { stage } = game;
	const screen = screenOf(game);
	const turn = turnOf(game);
	// Клетку под фокусом могли убрать крестиком.
	const place = `${screen}:${turn?.index ?? ""}:${turn?.asked.join() ?? ""}:${game.answers.length}`;
	const seen = useRef(place);
	useLayoutEffect(() => {
		// На входе фокус ставит страница.
		if (seen.current === place) return;
		seen.current = place;
		menu.value = false;
		focus();
	}, [place, focus, menu]);
	const deck = runner.deck.value;
	const where = progressText(game, deck);
	// Ошибка добавляет впереди повтор строки: назад полоска от этого не идёт.
	const top = useRef({ key: "", share: 0 });
	const key = `${game.mode}:${game.round}:${game.stage.kind === "start"}`;
	const saved = resume.value;
	const now = deck ? shareOf(game, deck) : saved && resumeShare(saved);
	if (top.current.key !== key) top.current = { key, share: 0 };
	if (deck && now !== null)
		top.current.share = Math.max(top.current.share, partOf(now));
	const percent = Math.round(
		(deck ? top.current.share : now ? partOf(now) : 0) * 100,
	);
	const rounds = deck && game.mode === "clip" ? deck.rounds.length : 0;
	return (
		<>
			{now !== null && (
				<div
					class="bar"
					role="progressbar"
					aria-valuenow={percent}
					aria-valuetext={where || undefined}
					title={where || undefined}
					data-testid="practice-bar"
				>
					<i style={{ width: `${percent}%` }} />
				</div>
			)}
			<header>
				<h1>{title}</h1>
				{now && game.stage.kind !== "finished" && (
					<span class="progress" data-testid="practice-count">
						{rounds > 1 &&
							`${t("Round {round} of {rounds}", { round: game.round + 1, rounds })} · `}
						{/* «3 / 12» — слева направо и при арабском интерфейсе (30b). */}
						<bdi dir="ltr">
							{now.done} / {now.total}
						</bdi>
					</span>
				)}
				<span class="unseen" data-testid="practice-progress">
					{where}
				</span>
				<button
					type="button"
					data-testid="practice-blur"
					aria-pressed={blur.value}
					onClick={() => progress.setBlur(!blur.peek())}
				>
					{t("Blur video")}
				</button>
				<button type="button" data-testid="practice-stop" onClick={onStop}>
					{t("Stop|exit")}
				</button>
			</header>
			{stage.kind === "start" ? (
				<StartScreen
					subtitles={deps.subtitles}
					asked={asked}
					canBegin={canBegin}
					runner={runner}
					settings={settings}
					asr={deps.asr}
					{...(deps.speechLang && { speechLang: deps.speechLang })}
					here={here}
					resume={resume}
					ready={progress.ready}
					row={progress.row}
					onMuted={progress.setMuted}
					translation={translation}
					onAnswered={focus}
					onContinue={() => begin("continue")}
					onBegin={() => begin("start")}
					onHere={() => begin("here")}
				/>
			) : stage.kind === "finished" ? (
				<Summary
					totals={stage.summary}
					runner={runner}
					best={progress.best}
					onDone={onStop}
				/>
			) : (
				<PlayScreen
					runner={runner}
					hint={settings.value.value.hint}
					boxes={boxes}
					menu={menu}
					translation={translation}
					popup={deps.popup}
					talk={talk}
					onAnswered={focus}
					onHelp={(command) => {
						menu.value = false;
						// Пункта под фокусом больше нет. До `pick`: поле вопроса берёт фокус после
						// отрисовки, и `focus` не должен его отобрать.
						focus();
						pick(command);
					}}
				/>
			)}
		</>
	);
}
