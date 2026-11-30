import { computed, type ReadonlySignal, type Signal } from "@preact/signals";
import { useLayoutEffect, useRef } from "preact/hooks";
import type { Subtitles } from "../../episode-status";
import { t } from "../../i18n";
import { askedCount } from "../deck";
import type { Deck, Game, Turn } from "../game";
import { activeStage, type PracticeRunner } from "../runner";
import type { PracticeSettingsControl } from "../settings";
import { type Boxes, createBoxes } from "./boxes";
import { type KeyContext, keyAction, screenOf } from "./keys";
import { PlayScreen } from "./PlayScreen";
import { StartScreen } from "./StartScreen";
import { Summary } from "./Summary";

export interface PracticePanelDeps {
	title: string;
	subtitles: ReadonlySignal<Subtitles>;
	asr: boolean;
	speechLang?: string;
	/** Колода по субтитрам и настройкам сейчас. */
	deck(): Deck;
	settings: PracticeSettingsControl;
	runner: PracticeRunner;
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
		return t(`Missed ${k} of ${n}`, `Ошибки ${k} из ${n}`);
	}
	const i = "turn" in stage ? stage.turn.index : stage.target;
	const n = deck.phrases.length;
	return t(`Phrase ${i + 1} of ${n}`, `Фраза ${i + 1} из ${n}`);
}

/** Общее у панели и её слушателей: клавиши и фокус живут вне Preact. */
export interface PanelControl {
	deps: PracticePanelDeps;
	boxes: Boxes;
	asked: ReadonlySignal<number>;
	canBegin: ReadonlySignal<boolean>;
	begin(): void;
	focus(): void;
	onKey(event: KeyboardEvent): void;
	onMouseDown(event: MouseEvent): void;
}

export function createPanelControl(
	deps: PracticePanelDeps,
	root: HTMLElement,
): PanelControl {
	const { runner, settings, subtitles } = deps;
	const boxes = createBoxes();
	const asked = computed(() => {
		const { repeats } = settings.value.value;
		return subtitles.value.kind === "track"
			? askedCount(deps.deck().phrases, repeats)
			: 0;
	});
	const canBegin = computed(() => asked.value > 0 && !runner.ad.value);
	const begin = () => {
		if (canBegin.peek()) runner.begin(deps.deck());
	};
	const screen = () => screenOf(runner.game.peek());

	const focus = () => {
		// После рекламы — в ту же клетку, у новой фразы — в первую.
		const now = screen();
		if (now !== "write" && now !== "ad") boxes.clear();
		const turn = screen() === "write" ? turnOf(runner.game.peek()) : null;
		const box =
			turn &&
			(boxes.active ??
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
		};
	};

	const move = (from: number, by: 1 | -1, caret: "start" | "end") => {
		const asked = turnOf(runner.game.peek())?.asked ?? [];
		const to = asked[asked.indexOf(from) + by];
		if (to !== undefined) boxes.focus(to, caret);
	};

	return {
		deps,
		boxes,
		asked,
		canBegin,
		begin,
		focus,
		onKey(event) {
			const ctx = contextOf(event);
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
	const { deps, boxes, asked, canBegin, begin, focus } = control;
	const { title, runner, settings, blur, onStop } = deps;
	const game = runner.game.value;
	const { stage } = game;
	const screen = screenOf(game);
	const place = `${screen}:${turnOf(game)?.index ?? ""}:${game.answers.length}`;
	const seen = useRef(place);
	useLayoutEffect(() => {
		// На входе фокус ставит страница.
		if (seen.current === place) return;
		seen.current = place;
		focus();
	}, [place, focus]);
	const progress = progressText(game, runner.deck.value);
	return (
		<>
			<header>
				<h1>{title}</h1>
				<span class="progress" data-testid="practice-progress">
					{progress}
				</span>
				<button
					type="button"
					data-testid="practice-blur"
					aria-pressed={blur.value}
					onClick={() => {
						blur.value = !blur.peek();
					}}
				>
					{t("Blur video", "Размыть видео")}
				</button>
				<button type="button" data-testid="practice-stop" onClick={onStop}>
					{t("Stop", "Выйти")}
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
					onBegin={begin}
				/>
			) : stage.kind === "finished" ? (
				<Summary totals={stage.summary} runner={runner} onDone={onStop} />
			) : (
				<PlayScreen
					runner={runner}
					hint={settings.value.value.hint}
					boxes={boxes}
				/>
			)}
		</>
	);
}
