import type { ReadonlySignal } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../i18n";
import type { WordCard } from "../word-card";
import { Companion } from "./Companion";
import { parseInline } from "./markdown";
import { isolate } from "./power";
import { useSmoothText } from "./smooth";

/** Объяснение реплики (F13): текст растёт потоком, пока `streaming`. */
export interface ExplainView {
	state: "streaming" | "ready" | "needs-key" | "error";
	text: string;
}

/** Реплика мини-чата (27d): вопрос ученика или ответ компаньона, который ещё может идти потоком. */
export interface ChatLine {
	role: "user" | "assistant";
	text: string;
	state: ExplainView["state"];
}

/** Мини-чат под объяснением: `open` — поле ввода показано, попап закреплён. */
export interface ChatView {
	open: boolean;
	turns: ChatLine[];
}

/** Что показывает попап: карточка слова под мышью и где оно в плашке. */
export interface PopupView {
	/** Середина слова от левого края плашки, px. */
	left: number;
	/** Верх слова от верха плашки, px: попап встаёт над самим словом, а не над плашкой. */
	top: number;
	card: WordCard | { kind: "loading"; word: string };
	/** Перевод слова без статьи: `undefined` — ещё переводится, `null` — нечем. */
	fallback?: string | null;
	/** Объяснение реплики: нет — по слову не кликали. */
	explain?: ExplainView;
	/** Мини-чат по объяснению (27d). */
	chat?: ChatView;
	/** Слово входит в идиому (F5): всё выражение как в реплике и его значение. */
	idiom?: { text: string; meaning: string };
	/** Выделенное мышью словосочетание (этап 16). */
	phrase?: boolean;
	/** Словарь языка дорожки ещё грузится (Я6): «German dictionary: 40 %». */
	dictProgress?: string;
	/** Можно сохранить (F6): `ids` — записи этого слова, есть — вместо «+» стоит ✓. Нет поля — кнопки нет. */
	save?: { ids: string[]; known?: boolean };
}

export interface PopupHandlers {
	/** Мышь на попапе: не закрывать. */
	keep(): void;
	/** Мышь ушла с попапа. */
	leave(): void;
	/** «+»: сохранить слово (F6). */
	add?(): void;
	/** ✓: убрать слово из коллекции. */
	remove?(ids: string[]): void;
	/** Клик по ответу компаньона: открыть мини-чат (27d). */
	openChat?(): void;
	/** Вопрос из поля чата. */
	ask?(question: string): void;
	/** Esc в поле чата: закрыть его. */
	closeChat?(): void;
}

const NEEDS_KEY = () => t("key needed");
const FAILED = () => t("didn’t work out");

// Только перевод, по слову в строке (живая проверка 14a): само слово и так видно под попапом.
function lines(view: PopupView): string[] {
	const { card } = view;
	if (card.kind === "words") return card.words;
	if (card.kind === "note") return [card.note];
	if (card.kind === "loading") return ["…"];
	if (view.fallback === undefined) return ["…"];
	if (view.fallback) return [view.fallback];
	// Переводчик строки не дал (Н7): английское значение статьи лучше, чем «нет в словаре».
	return card.gloss ?? [t("not in the dictionary")];
}

/** Начальная форма с родом над переводами (Я6b): «die Zeile», «sein». */
const lemmaOf = ({ card }: PopupView): string | undefined =>
	card.kind === "words" || card.kind === "unknown" ? card.lemma : undefined;

function explainText({ state, text }: ExplainView): string {
	if (state === "needs-key") return NEEDS_KEY();
	if (state === "error") return text ? `${text} (${FAILED()})` : FAILED();
	return text;
}

/** Компаньон думает: три точки бегут рядом с ним, пока не пришло первое слово ответа. */
function Dots() {
	return (
		<div class="dots" data-testid="thinking" aria-hidden="true">
			<i />
			<i />
			<i />
		</div>
	);
}

/**
 * Ответ компаньона: текст появляется плавно, когда до него дошла очередь (`active`); допечатал —
 * `onDone`, дальше следующая реплика. Ответа ещё нет — точки. Не вышло — пометка.
 */
function Answer({
	line,
	testid,
	active,
	onDone,
	onClick,
	askable,
}: {
	line: ExplainView;
	testid: string;
	active: boolean;
	onDone: () => void;
	onClick?: () => void;
	askable?: boolean;
}) {
	const full = explainText(line);
	const text = useSmoothText(full, active);
	const done =
		active && text.length === full.length && line.state !== "streaming";
	useEffect(() => {
		if (done) onDone();
	}, [done]);
	if (!active) return null;
	if (!full) return line.state === "streaming" ? <Dots /> : null;
	return (
		<div
			class="say"
			dir="auto"
			data-testid={testid}
			data-askable={askable ? t("Ask a follow-up") : undefined}
			{...(askable && {
				role: "button",
				tabIndex: -1,
				onClick,
				onKeyDown: (event: KeyboardEvent) => {
					if (event.key === "Enter") onClick?.();
				},
			})}
		>
			<Rich text={text} />
		</div>
	);
}

// Вопрос ученика появляется, когда до него дошла очередь, и через миг передаёт её ответу.
const QUESTION_PAUSE_MS = 120;

function Question({
	text,
	active,
	onDone,
}: {
	text: string;
	active: boolean;
	onDone: () => void;
}) {
	useEffect(() => {
		if (!active) return;
		const timer = setTimeout(onDone, QUESTION_PAUSE_MS);
		return () => clearTimeout(timer);
	}, [active]);
	if (!active) return null;
	return (
		<div class="q" data-testid="chat-question" dir="auto">
			{text}
		</div>
	);
}

/** Поле вопроса: Enter — спросить, Esc — закрыть. Клавиши до сайта и до Words EX не доходят. */
function ChatInput({
	busy,
	onAsk,
	onClose,
}: {
	busy: boolean;
	onAsk?: (question: string) => void;
	onClose?: () => void;
}) {
	const [value, setValue] = useState("");
	const ref = useRef<HTMLInputElement>(null);
	useEffect(() => ref.current?.focus(), []);
	const stop = (event: Event) => event.stopPropagation();
	return (
		<input
			ref={ref}
			class="ask"
			data-testid="chat-input"
			placeholder={t("Ask about this line…")}
			value={value}
			onInput={(event) => setValue(event.currentTarget.value)}
			onKeyDown={(event) => {
				event.stopPropagation();
				if (event.key === "Escape") onClose?.();
				else if (event.key === "Enter" && !busy && value.trim()) {
					onAsk?.(value);
					setValue("");
				}
			}}
			onKeyUp={stop}
			onKeyPress={stop}
		/>
	);
}

/**
 * Объяснение (27c): компаньон думает, пока ответа нет, и рядом бегут точки; ответ появляется
 * рядом с ним плавно, будто это он сказал. Не вышло — компаньон озадачен. Клик по любому ответу —
 * мини-чат (27d): вопросы ученика справа, ответы компаньона — тем же столбцом.
 */
export function Explanation({
	explain,
	chat,
	on,
}: {
	/** Нет — разговор без объяснения слова: чат игры (Д6). */
	explain?: ExplainView;
	chat?: ChatView;
	on: Pick<PopupHandlers, "openChat" | "ask" | "closeChat">;
}) {
	const thread = useRef<HTMLDivElement>(null);
	const last = chat?.turns.at(-1);
	const latest = last?.role === "assistant" ? last : explain;
	const mood =
		latest === undefined
			? "talking"
			: latest.state === "needs-key" || latest.state === "error"
				? "puzzled"
				: latest.state === "streaming" && !latest.text
					? "thinking"
					: "talking";
	const busy = latest?.state === "streaming";
	// Новый вопрос или ответ — столбец прокручен вниз.
	const tail = `${chat?.turns.length ?? 0}:${last?.text.length ?? 0}:${chat?.open}`;
	useEffect(() => {
		const el = thread.current;
		if (el && tail) el.scrollTop = el.scrollHeight;
	}, [tail]);
	// Разговор показывается сверху вниз (27d): реплика ждёт, пока допечатается предыдущая, — два
	// ответа сразу компаньон не печатает. Шаг 0 — объяснение, дальше реплики чата по порядку.
	// Объяснения нет — разговор начинается с вопроса.
	const [step, setStep] = useState(explain ? 0 : 1);
	const reach = (i: number) => () => setStep((now) => Math.max(now, i + 1));
	// Клик по любому ответу компаньона открывает поле вопроса.
	const askable = (line: ExplainView) =>
		line.state === "ready" && !chat?.open && Boolean(on.openChat);
	return (
		<div
			class="explanation"
			data-testid="explanation"
			data-state={explain?.state}
		>
			<Companion mood={mood} />
			<div class="thread" ref={thread}>
				{explain && (
					<Answer
						line={explain}
						testid="explanation-text"
						active
						onDone={reach(0)}
						askable={askable(explain)}
						onClick={on.openChat}
					/>
				)}
				{chat?.turns.map((turn, i) =>
					turn.role === "user" ? (
						<Question
							key={`q${i}`}
							text={turn.text}
							active={step >= i + 1}
							onDone={reach(i + 1)}
						/>
					) : (
						<Answer
							key={`a${i}`}
							line={turn}
							testid="chat-answer"
							active={step >= i + 1}
							onDone={reach(i + 1)}
							askable={askable(turn)}
							onClick={on.openChat}
						/>
					),
				)}
				{chat?.open && (
					<ChatInput busy={busy} onAsk={on.ask} onClose={on.closeChat} />
				)}
			</div>
		</div>
	);
}

// Объяснение с выделениями модели: `**power**` — жирным, а не звёздочками.
function Rich({ text }: { text: string }) {
	return (
		<>
			{parseInline(text).map((part, i) => {
				const key = `${i}:${part.kind}`;
				if (part.kind === "bold") return <b key={key}>{part.text}</b>;
				if (part.kind === "italic") return <i key={key}>{part.text}</i>;
				if (part.kind === "code") return <code key={key}>{part.text}</code>;
				return part.text;
			})}
		</>
	);
}

// Низ попапа: «+», после сохранения ✓. Вспыхивает, только если нажали здесь: попап, открытый на
// уже сохранённом слове, спокоен.
function Foot({
	ids,
	known,
	onAdd,
	onRemove,
}: {
	ids: string[];
	/** Слова нет в коллекции, но оно уже в Words (подсветка из `known`): «+» не предлагаем. */
	known?: boolean;
	onAdd?: () => void;
	onRemove?: (ids: string[]) => void;
}) {
	const [pressed, setPressed] = useState(false);
	if (ids.length)
		return (
			<button
				type="button"
				class="foot"
				data-testid="word-added"
				data-saved=""
				data-fresh={pressed ? "" : undefined}
				aria-label={t("Remove from words")}
				onClick={() => {
					setPressed(false);
					onRemove?.(ids);
				}}
			>
				✓
			</button>
		);
	if (known)
		return (
			<button
				type="button"
				class="foot"
				data-testid="word-known"
				data-saved=""
				disabled
				title={t("Already in Words")}
				aria-label={t("Already in Words")}
			>
				✓
			</button>
		);
	return (
		<button
			type="button"
			class="foot"
			data-testid="word-add"
			aria-label={t("Add to words")}
			onClick={() => {
				setPressed(true);
				onAdd?.();
			}}
		>
			+
		</button>
	);
}

/**
 * Попап слова (F5): над словом, словарные переводы; после клика по слову под ними — объяснение
 * реплики (F13). Клики до плеера не доходят.
 */
export function WordPopup({
	view,
	on,
}: {
	view: ReadonlySignal<PopupView | null>;
	on: PopupHandlers;
}) {
	const ref = useRef<HTMLDivElement>(null);
	const current = view.value;
	const shown = Boolean(current);
	useEffect(() => {
		if (ref.current) isolate(ref.current);
	}, [shown]);
	if (!current) return null;
	const { explain } = current;
	return (
		<div
			ref={ref}
			class="pop"
			data-testid="word-popup"
			data-state={current.card.kind}
			data-word={current.card.word}
			data-wide={explain ? "" : undefined}
			data-idiom={current.idiom ? "" : undefined}
			data-phrase={current.phrase ? "" : undefined}
			style={{ left: `${current.left}px`, top: `${current.top}px` }}
			onPointerEnter={on.keep}
			onPointerLeave={on.leave}
		>
			{current.idiom && (
				<div class="idiom-card" data-testid="idiom">
					<div class="idiom-expr" dir="auto">
						{current.idiom.text}
					</div>
					<div class="idiom-meaning" dir="auto">
						{current.idiom.meaning}
					</div>
				</div>
			)}
			{lemmaOf(current) && (
				<div class="word-lemma" data-testid="word-lemma" dir="auto">
					{lemmaOf(current)}
				</div>
			)}
			{lines(current).map((line) => (
				<div
					class={current.card.kind === "note" ? "ru-word note" : "ru-word"}
					key={line}
					// Слово и значения — на своих языках, не по направлению интерфейса (30b).
					dir="auto"
				>
					{line}
				</div>
			))}
			{current.dictProgress && (
				<div class="dict-progress" data-testid="dict-progress">
					{current.dictProgress}
				</div>
			)}
			{explain && <Explanation explain={explain} chat={current.chat} on={on} />}
			{current.save && (
				<Foot
					key={current.card.word}
					ids={current.save.ids}
					known={current.save.known}
					onAdd={on.add}
					onRemove={on.remove}
				/>
			)}
		</div>
	);
}
