import { effect, signal } from "@preact/signals";
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import LOGO from "../../assets/logo-96.png?inline";
import { type AudioPrompt, leftText } from "../audio-prompt";
import { followUiLang, mbText, plural, t, uiLang } from "../i18n";
import { type LangPair, PACK_MB, pairName } from "../languages";
import type { PowerState } from "../power-state";
import type { RatePrompt } from "../rate-prompt";
import type { PackState, TranslationControl } from "../translate-runner";
import { CONFIRM_STYLE, ConfirmBar, confirmText } from "./confirm";
import { followFullscreen } from "./fullscreen";

const STYLE = `
:host { position: absolute; inset: 0; pointer-events: none; z-index: 70; }
button {
	all: unset; box-sizing: border-box; display: flex; width: 100%; align-items: center;
	justify-content: space-between; gap: 12px; padding: 8px 10px; border-radius: 4px; cursor: pointer;
}
.flash {
	position: absolute; left: 50%; top: 12%; transform: translateX(-50%);
	padding: 8px 14px; border-radius: 8px; background: rgba(28, 28, 28, 0.9); color: #fff;
	font: 500 15px/1.3 system-ui, sans-serif; white-space: nowrap;
}
.ask .progress { opacity: 0.7; font-size: 13px; font-variant-numeric: tabular-nums; }
/* Ход записи (27j) — как полоса перевода: доля пройденных фраз и бегущий блик. */
.ask .bar {
	position: relative; height: 4px; border-radius: 2px; background: rgba(255, 255, 255, 0.14);
	overflow: hidden;
}
.ask .fill {
	position: absolute; inset: 0 auto 0 0; border-radius: 2px;
	background: linear-gradient(90deg, #4f7cff, #ffe9a8); transition: width 0.4s ease;
}
.ask .bar::after {
	content: ""; position: absolute; inset: 0; width: 30%;
	background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.55), transparent);
	animation: ask-sweep 1.4s ease-in-out infinite;
}
@keyframes ask-sweep { from { transform: translateX(-100%); } to { transform: translateX(340%); } }
@media (prefers-reduced-motion: reduce) { .ask .bar::after { animation: none; } }
/* Значок записи (Л6c): справа посередине — тонкая таблетка; вопрос плавно выезжает влево. */
.chip {
	position: absolute; right: 12px; top: calc(50% + var(--words-ex-chip-shift, 0px));
	transform: translateY(-50%); pointer-events: auto; z-index: 1; box-sizing: border-box;
	display: flex; flex-direction: row-reverse; align-items: center; min-height: 36px;
	padding: 0 6px; border-radius: 18px; background: rgba(20, 20, 20, 0.82); color: #fff;
	font: 500 13px/1.3 system-ui, sans-serif; white-space: nowrap;
	box-shadow: 0 2px 10px rgba(0, 0, 0, 0.35); transition: top 0.2s ease;
	animation: chip-in 0.25s ease-out;
}
@keyframes chip-in { from { opacity: 0; transform: translate(12px, -50%); } }
.chip .more {
	display: flex; align-items: center; gap: 8px; overflow: hidden; max-width: 0; opacity: 0;
	visibility: hidden; padding-inline-start: 0;
	transition: max-width 0.3s ease, opacity 0.2s ease, visibility 0s linear 0.3s, padding 0.3s ease;
}
.chip.open .more {
	max-width: 520px; opacity: 1; visibility: visible; padding-inline-start: 6px;
	transition: max-width 0.3s ease, opacity 0.25s ease 0.05s, visibility 0s, padding 0.3s ease;
}
.chip.wrap { border-radius: 12px; }
.chip.wrap .more { white-space: normal; max-width: 340px; padding: 8px 4px 8px 8px; }
.chip .mini {
	all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 6px;
	height: 36px; padding: 0 6px; cursor: pointer; font-variant-numeric: tabular-nums;
}
.chip .dot { width: 9px; height: 9px; border-radius: 50%; background: #e50914; flex: none; }
.chip .dot.live { animation: chip-pulse 1.2s ease-in-out infinite; }
@keyframes chip-pulse { 50% { opacity: 0.3; } }
@media (prefers-reduced-motion: reduce) {
	.chip, .chip .dot.live { animation: none; }
	.chip .more, .chip.open .more { transition: none; }
}
.chip .count {
	min-width: 18px; padding: 0 5px; border-radius: 9px; background: rgba(255, 255, 255, 0.16);
	text-align: center; font-size: 12px; line-height: 18px; box-sizing: border-box;
}
.chip .more button {
	all: unset; box-sizing: border-box; cursor: pointer; padding: 4px 10px; border-radius: 12px;
	font: 500 12px/1.3 system-ui, sans-serif; background: rgba(255, 255, 255, 0.12);
}
.chip .more button:hover { background: rgba(255, 255, 255, 0.24); }
.chip .more button.yes { background: #fff; color: #111; }
.chip .more button.yes:hover { background: #e8e8e8; }
.chip .more button.close { padding: 2px 6px; background: none; opacity: 0.6; font-size: 15px; }
.chip .more button.close:hover { opacity: 1; background: none; }
.chip .star { width: 18px; height: 18px; fill: #ffcf4a; }
.chip.rate.open .more { max-width: 640px; }
/* Узкий плеер: вопрос и кнопки — в несколько строк. */
:host { container-type: inline-size; }
@container (max-width: 660px) {
	.chip.rate.open { border-radius: 12px; }
	.chip.rate.open .more {
		flex-wrap: wrap; white-space: normal; max-width: min(300px, calc(100cqw - 70px)); padding: 8px 4px 8px 8px;
	}
}
.chip .progress { opacity: 0.75; font-variant-numeric: tabular-nums; }
.chip .bar {
	position: relative; width: 64px; height: 3px; border-radius: 2px; flex: none;
	background: rgba(255, 255, 255, 0.16); overflow: hidden;
}
.chip .fill {
	position: absolute; inset: 0 auto 0 0; border-radius: 2px;
	background: linear-gradient(90deg, #4f7cff, #ffe9a8); transition: width 0.4s ease;
}
${CONFIRM_STYLE}`;

type TranslationUi = Pick<TranslationControl, "status" | "gesture" | "answer">;

/** «Перевод German → Russian» в плашке скачивания; пары нет — как до Я3. */
function downloadTitle(state: { pair?: LangPair }): string {
	const pair = state.pair ? pairName(state.pair, uiLang.value) : "en→ru";
	return t("Translation {pair}", { pair });
}

// Что с переводчиком (F14): языковой пакет Chrome или ключ облачного провайдера.
export function packText(state: PackState): string {
	switch (state.kind) {
		case "checking":
			return t("Translation: checking…");
		case "unavailable":
			return t("Translation is unavailable in this browser");
		case "needs-download":
			if (state.pair) {
				const pair = pairName(state.pair, uiLang.value);
				return t("Translation {pair}: language pack needed{mb}", {
					pair,
					mb: mbText(state.mb),
				});
			}
			return t("Translation: language pack needed");
		case "downloading":
			return t("Translation: downloading {pct}%", {
				pct: Math.round(state.progress * 100),
			});
		case "ready":
			return state.by
				? t("Translation: {by}", { by: state.by })
				: t("Translation ready");
		case "needs-key":
			if (state.pair) {
				const pair = pairName(state.pair, uiLang.value);
				return t(
					"Translation: Chrome doesn’t translate {pair} — {vendor} key needed in Settings",
					{ pair, vendor: state.vendor ?? t("provider|key") },
				);
			}
			if (state.setup)
				return t("Translation: set up {vendor} in Settings", {
					vendor: state.vendor ?? t("the provider|setup"),
				});
			return t("Translation: {vendor} key needed in Settings", {
				vendor: state.vendor ?? t("provider|key"),
			});
		case "bad-key":
			return t("Translation: the {vendor} key didn’t work", {
				vendor: state.vendor ?? t("provider|key"),
			});
		case "confirm":
			return confirmText(state);
	}
}

/** «Words EX: на слух · только это видео» — подсказка кнопки и вспышка после нажатия. */
function powerText(power: PowerState): string {
	const on = power.enabled.value;
	const temporary = power.temporary.value;
	if (!on)
		return temporary
			? t("Words EX is off for this video")
			: t("Words EX is off");
	const mode = power.mode.value === "always" ? t("always") : t("by ear");
	const only = temporary ? t(" · this video only") : "";
	return `Words EX: ${mode}${only}`;
}

/**
 * Значок записи в конце серии (Л6c, DECISIONS п. 237): справа посередине плеера, вместо плашки
 * 27j. Тонкая таблетка: справа точка и число фраз (или ход записи), вопрос плавно выезжает влево —
 * после короткого наведения или по клику. Точка остаётся под курсором: клик по значку не попадёт
 * в «×». Подсказка, ошибка и итог раскрыты сразу — их надо прочитать. Текст вопроса всегда в DOM.
 */
const HOVER_OPEN_MS = 150;

/** Таблетка справа посередине: значок `mini` на месте, остальное выезжает влево. */
function Chip(props: {
	role: "status" | "alert" | "alertdialog";
	testid: string;
	/** Смена вида сворачивает закреплённое кликом. */
	kind: string;
	/** Раскрыта без наведения: подсказку, ошибку и итог надо прочитать. */
	always?: boolean;
	extra?: string;
	mini: ((pin: () => void) => preact.ComponentChildren) | null;
	onHover(inside: boolean): void;
	children: preact.ComponentChildren;
}) {
	const [over, setOver] = useState(false);
	const [pinned, setPinned] = useState(false);
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	useEffect(() => {
		if (props.always) setPinned(false);
	}, [props.kind, props.always]);
	useEffect(() => () => clearTimeout(timer.current), []);
	const open = props.always || over || pinned;
	return (
		<div
			class={`chip${open ? " open" : ""}${props.extra ?? ""}`}
			role={props.role}
			data-testid={props.testid}
			data-open={String(Boolean(open))}
			onPointerEnter={() => {
				clearTimeout(timer.current);
				timer.current = setTimeout(() => setOver(true), HOVER_OPEN_MS);
				props.onHover(true);
			}}
			onPointerLeave={() => {
				clearTimeout(timer.current);
				setOver(false);
				setPinned(false);
				props.onHover(false);
			}}
		>
			{props.mini?.(() => setPinned(true))}
			<div class="more">{props.children}</div>
		</div>
	);
}

/**
 * Просьба оценить (этап 37c): видео кончилось — звёздочка, вопрос выезжает при наведении. Места
 * одно на двоих: пока висит плашка записи, звёздочки нет.
 */
function RateChip({ prompt }: { prompt: RatePrompt }) {
	const videos = prompt.view.value;
	if (videos === null) return null;
	return (
		<Chip
			role="alertdialog"
			testid="rate-prompt"
			kind="ask"
			extra=" rate"
			mini={(pin) => (
				<button
					type="button"
					class="mini"
					aria-label={t("Rate Words EX")}
					onClick={pin}
				>
					<svg class="star" viewBox="0 0 24 24" aria-hidden="true">
						<path d="M12 2l3 6.6 7.2.8-5.4 4.9 1.5 7.1L12 17.8 5.7 21.4l1.5-7.1L1.8 9.4 9 8.6z" />
					</svg>
				</button>
			)}
			onHover={prompt.hover}
		>
			<span>
				{plural(
					videos,
					"{n} video with Words EX so far. Rate the extension?",
					"{n} videos with Words EX so far. Rate the extension?",
				)}
			</span>
			<button
				type="button"
				class="yes"
				data-testid="rate-yes"
				onClick={() => void prompt.rate()}
			>
				{t("Rate")}
			</button>
			<button
				type="button"
				data-testid="rate-later"
				onClick={() => void prompt.later()}
			>
				{t("Later")}
			</button>
			<button
				type="button"
				data-testid="rate-never"
				onClick={() => void prompt.never()}
			>
				{t("Don’t ask again")}
			</button>
		</Chip>
	);
}

function AudioChip({ prompt }: { prompt: AudioPrompt }) {
	const view = prompt.view.value;
	if (!view) return null;
	const foldable = view.kind === "ask" || view.kind === "recording";
	const wrap = view.kind === "shortcut" || view.kind === "error";
	const close = (
		<button
			type="button"
			class="close"
			title={t("Not now")}
			aria-label={t("Not now")}
			data-testid="audio-prompt-close"
			onClick={() => prompt.dismiss()}
		>
			×
		</button>
	);
	let mini: ((pin: () => void) => preact.ComponentChildren) | null = null;
	let body: preact.ComponentChildren;
	let role: "status" | "alert" | "alertdialog" = "status";
	if (view.kind === "recording") {
		mini = (pin) => (
			<button
				type="button"
				class="mini"
				aria-label={t("Recording progress")}
				onClick={pin}
			>
				<span class="dot live" />
				{`${view.done + view.failed}/${view.total}`}
			</button>
		);
		body = (
			<>
				<span>{t("Recording audio for Words")}</span>
				<RecordBar {...view} />
			</>
		);
	} else if (view.kind === "done")
		body = (
			<>
				<span data-testid="audio-prompt-done">
					{view.failed
						? t("Sent to Words: {sent} of {total}", {
								sent: view.total - view.failed,
								total: view.total,
							})
						: t("Audio sent to Words ✓")}
				</span>
				{close}
			</>
		);
	else if (view.kind === "nothing")
		body = (
			<>
				<span data-testid="audio-prompt-nothing">
					{t("Every phrase already has audio")}
				</span>
				{close}
			</>
		);
	else if (view.kind === "error") {
		role = "alert";
		body = (
			<>
				<span>{view.error}</span>
				{close}
			</>
		);
	} else {
		role = "alertdialog";
		const n = view.phrases;
		mini = (pin) => (
			<button
				type="button"
				class="mini"
				aria-label={t("Save audio to Words?")}
				onClick={pin}
			>
				<span class="dot" />
				<span class="count" data-testid="audio-prompt-count">
					{n}
				</span>
			</button>
		);
		const question = (
			<span>
				{plural(
					n,
					"Save audio for {n} phrase to Words?",
					"Save audio for {n} phrases to Words?",
				)}
			</span>
		);
		body =
			view.kind === "shortcut" ? (
				<>
					<span>
						{question}{" "}
						<span class="progress" data-testid="audio-prompt-shortcut">
							{view.shortcut
								? t(
										"Press {shortcut} — Chrome allows recording only after the extension’s shortcut.",
										{ shortcut: view.shortcut },
									)
								: t(
										"Set a shortcut in Settings → Record shortcut, then press it.",
									)}
						</span>
					</span>
					{close}
				</>
			) : (
				<>
					{question}
					<button
						type="button"
						class="yes"
						data-testid="audio-prompt-record"
						onClick={() => void prompt.record()}
					>
						{t("Record")}
					</button>
					<button
						type="button"
						class="close"
						title={t("Not now")}
						aria-label={t("Not now")}
						data-testid="audio-prompt-later"
						onClick={() => prompt.dismiss()}
					>
						×
					</button>
				</>
			);
	}
	return (
		<Chip
			role={role}
			testid="audio-prompt"
			kind={view.kind}
			always={!foldable}
			extra={wrap ? " wrap" : ""}
			mini={mini}
			onHover={prompt.hover}
		>
			{body}
		</Chip>
	);
}

// Плашки поверх плеера, только пока включено: вопрос о платном переводе и скачивание пакета.
function Bars({
	power,
	translation,
}: {
	power: PowerState;
	translation: TranslationUi;
}) {
	const state = translation.status.value;
	if (!power.enabled.value) return null;
	if (state.kind === "confirm")
		return (
			<ConfirmBar
				state={state}
				onAnswer={(yes) => translation.answer(yes)}
				// Включили случайно — выключаем только это видео.
				onClose={() => power.offForVideo()}
			/>
		);
	if (state.kind === "downloading")
		return (
			<div class="ask" data-testid="download">
				<span>{downloadTitle(state)}</span>
				<span class="progress">
					{t("Downloading {pct}%", { pct: Math.round(state.progress * 100) })}
				</span>
			</div>
		);
	if (state.kind !== "needs-download") return null;
	return (
		<div class="ask" data-testid="download">
			<span data-testid="download-text">
				{downloadTitle(state)}
				{(state.mb ?? 0) > PACK_MB
					? t(": Chrome language packs needed{mb}", { mb: mbText(state.mb) })
					: t(": Chrome language pack needed{mb}", { mb: mbText(state.mb) })}
			</span>
			<div class="buttons">
				<button
					type="button"
					class="yes"
					data-testid="download-start"
					// Клик — жест: пакет качается только по нему (F14).
					onClick={() => translation.gesture({ now: true })}
				>
					{t("Download")}
				</button>
			</div>
		</div>
	);
}

const FLASH_MS = 1500;
const SKIP_FLASH_MS = 800;
const NOTICE_MS = 4000;

// Значок — логотип Words (этап 27): выключено — серый и приглушённый, включено — цветной,
// только это видео — с пунктирной рамкой. Картинка встроена data-URL: без web_accessible_resources.
const ICON = `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none">
<defs><filter id="words-ex-gray"><feColorMatrix type="saturate" values="0"/></filter></defs>
<rect x="1.75" y="1.75" width="20.5" height="20.5" rx="5.5" stroke="currentColor" stroke-width="1.5" stroke-dasharray="3 2" visibility="hidden"/>
<image href="${LOGO}" x="2.5" y="2.5" width="19" height="19"/>
</svg>`;

// События, по которым сайт ставит паузу или разворачивает плеер: до него они доходить не должны.
const SWALLOWED = [
	"pointerdown",
	"pointerup",
	"mousedown",
	"mouseup",
	"click",
	"dblclick",
] as const;

export function isolate(el: HTMLElement) {
	for (const type of SWALLOWED)
		el.addEventListener(type, (event) => {
			event.stopPropagation();
			// Без фокуса на кнопке: иначе Пробел «нажмёт» её ещё раз. Полю ввода (чат, 27d) фокус нужен.
			if (type === "mousedown" && !(event.target instanceof HTMLInputElement))
				event.preventDefault();
		});
}

/**
 * Кнопка Words EX без меню (F2, этап 3c): нажатие — выкл → «всегда» → «на слух» → выкл, навсегда.
 * Куда поставить кнопку, решает платформа (`PlayerChrome`). Плашки и вспышка живут в контейнере
 * плеера и уезжают в полноэкранный режим. Настройки — в боковой панели.
 */
/** Зазор плашки над кнопками сайта и её наименьшая высота над низом плеера, px. */
const ASK_GAP_PX = 14;
const ASK_MIN_PX = 24;

/** Полоса записи (27j): «2 of 5 phrases · about 20 s left». */
function RecordBar({
	done,
	failed,
	total,
	leftMs,
}: {
	done: number;
	failed: number;
	total: number;
	leftMs?: number;
}) {
	const processed = done + failed;
	const pct = total ? Math.round((processed / total) * 100) : 0;
	return (
		<>
			<div
				class="bar"
				role="progressbar"
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={pct}
				data-testid="audio-prompt-bar"
			>
				<div class="fill" style={{ width: `${pct}%` }} />
			</div>
			<span class="progress" data-testid="audio-prompt-progress">
				{plural(total, "{done} of {n} phrase", "{done} of {n} phrases", {
					done: processed,
				})}
				{leftMs !== undefined && ` · ${leftText(leftMs)}`}
			</span>
		</>
	);
}

export function mountPowerButton(
	initial: HTMLElement,
	power: PowerState,
	translation?: TranslationUi,
	/** CSS-высота плашек над низом плеера: выше панели и кнопок сайта. */
	askBottom?: string,
	/** Подсказку над кнопкой рисует сайт (YouTube): системную `title` не ставим. */
	siteTooltip = false,
	/** Предложение записать аудио в конце серии (27j). */
	audioPrompt?: AudioPrompt,
	/** Своя подпись кнопки-предложения (Л8); клавиши E у такой кнопки нет. */
	ownLabel?: () => string,
	/** Просьба оценить в конце видео (этап 37c). */
	ratePrompt?: RatePrompt,
): {
	button: HTMLButtonElement;
	moveTo(container: HTMLElement): void;
	/** Сообщение поверх плеера на 4 с (F1): субтитров нет или недоступны. */
	notice(text: string): void;
	/** Перемотали на столько секунд (F3): короткая вспышка, сообщений не перебивает. */
	skip(seconds: number): void;
	/**
	 * Сколько пикселей над низом плеера заняли кнопки сайта справа (27j): панель, полоса лайков
	 * YouTube на весь экран, «Следующая серия» Netflix. Плашки встают прямо над ними.
	 */
	setAskSpace(px: number): void;
	/** Значок записи ниже середины плеера на `px` (Л6c): под боковой кнопкой сайта. */
	setChipShift(px: number): void;
	/** Плашки и вспышка не видны (Л4: кадр перестал быть главным). */
	setHidden(hidden: boolean): void;
	/** Снять кнопку, плашки, таймеры и слушатели (Л8). */
	destroy(): void;
} {
	let container = initial;
	const button = document.createElement("button");
	button.type = "button";
	button.id = "words-ex-button";
	button.tabIndex = -1;
	button.innerHTML = ICON;
	// E — включить только это видео (этап 3c): клавиша в подсказке, как у кнопок YouTube.
	if (!ownLabel) button.setAttribute("aria-keyshortcuts", "e");
	const ring = button.querySelector("rect");
	const logo = button.querySelector("image");
	const disposers: (() => void)[] = [];
	const unButton = effect(() => {
		const on = power.enabled.value;
		const temporary = power.temporary.value;
		const label = ownLabel?.() ?? powerText(power);
		const status = translation ? packText(translation.status.value) : "";
		// Подсказку сайта (YouTube) рисует платформа по `aria-label`; системная — только без неё.
		if (siteTooltip) button.removeAttribute("title");
		else button.title = status ? `${label}\n${status}` : label;
		button.setAttribute("aria-label", label);
		button.setAttribute("aria-pressed", String(on));
		button.dataset.mode = on ? power.mode.value : "off";
		button.dataset.temporary = String(temporary);
		button.dataset.status = status;
		ring?.setAttribute("visibility", temporary ? "visible" : "hidden");
		if (on) {
			logo?.removeAttribute("filter");
			logo?.removeAttribute("opacity");
		} else {
			logo?.setAttribute("filter", "url(#words-ex-gray)");
			logo?.setAttribute("opacity", "0.6");
		}
	});

	disposers.push(unButton);

	const host = document.createElement("div");
	host.id = "words-ex-controls";
	if (askBottom) host.style.setProperty("--words-ex-ask-bottom", askBottom);
	const root = host.attachShadow({ mode: "open" });
	const style = document.createElement("style");
	style.textContent = STYLE;
	const mountPoint = document.createElement("div");
	root.append(style, mountPoint);
	container.append(host);
	disposers.push(followFullscreen(host, () => container));
	disposers.push(followUiLang(mountPoint));
	isolate(host);
	isolate(button);

	// Вспышка с новым состоянием после кнопки или E: значок маленький, режим по нему не видно.
	const flash = signal<string | null>(null);
	let timer: ReturnType<typeof setTimeout> | undefined;
	// Сообщение (F1) не перебивает вспышку режима после клика и другое сообщение: ждёт в очереди
	// (Я10a, Н1: «нет субтитров на ваших языках» стирала подсказку об оригинале). Повтор того же — нет.
	let touching = false;
	let noticing: string | null = null;
	const queue: string[] = [];
	const showNotice = (text: string) => {
		flash.value = text;
		noticing = text;
		clearTimeout(timer);
		timer = setTimeout(() => {
			flash.value = null;
			noticing = null;
			const next = queue.shift();
			if (next) showNotice(next);
		}, NOTICE_MS);
	};
	let seen = power.touched.peek();
	const unTouched = effect(() => {
		const touched = power.touched.value;
		const label = powerText(power);
		if (touched === seen) return;
		seen = touched;
		// Вспышка режима важнее: показанное сообщение ждёт её конца, а если EX выключили — пропадает
		// вместе с очередью (Я10a: подсказку об оригинале стирал второй клик по кнопке).
		if (!power.enabled.peek()) queue.length = 0;
		else if (noticing) queue.unshift(noticing);
		noticing = null;
		flash.value = label;
		touching = true;
		clearTimeout(timer);
		timer = setTimeout(() => {
			touching = false;
			flash.value = null;
			const next = queue.shift();
			if (next) showNotice(next);
		}, FLASH_MS);
	});

	const unFlash = effect(() => {
		const shown = flash.value;
		render(
			<>
				{translation && <Bars power={power} translation={translation} />}
				{audioPrompt && <AudioChip prompt={audioPrompt} />}
				{ratePrompt && <RateChip prompt={ratePrompt} />}
				{shown && (
					<div class="flash" role="status" data-testid="flash">
						{shown}
					</div>
				)}
			</>,
			mountPoint,
		);
	});
	disposers.push(unTouched, unFlash);
	const onClick = (event: MouseEvent) => {
		// Кнопка-предложение включает сайт: скрипт страницы не должен нажать её сам (Л8).
		if (ownLabel && !event.isTrusted) return;
		// Клик — жест пользователя: языковой пакет можно качать только сейчас (F14).
		translation?.gesture();
		power.cycle();
	};
	button.addEventListener("click", onClick);
	return {
		button,
		skip(seconds) {
			if (touching || noticing) return;
			flash.value = `${seconds < 0 ? "−" : "+"}${t("{seconds} s", { seconds: Math.abs(seconds) })}`;
			clearTimeout(timer);
			timer = setTimeout(() => {
				flash.value = null;
			}, SKIP_FLASH_MS);
		},
		notice(text) {
			if (text === noticing || queue.includes(text)) return;
			if (touching || noticing) queue.push(text);
			else showNotice(text);
		},
		setAskSpace(px) {
			host.style.setProperty(
				"--words-ex-ask-bottom",
				`${Math.max(ASK_MIN_PX, px + ASK_GAP_PX)}px`,
			);
		},
		setChipShift(px) {
			host.style.setProperty("--words-ex-chip-shift", `${px}px`);
		},
		setHidden(hidden) {
			host.style.display = hidden ? "none" : "";
		},
		// Сайт заменил контейнер плеера: плашки переезжают за ним.
		moveTo(next) {
			container = next;
			if (!document.fullscreenElement?.contains(host)) next.append(host);
		},
		destroy() {
			for (const dispose of disposers) dispose();
			clearTimeout(timer);
			button.removeEventListener("click", onClick);
			button.remove();
			render(null, mountPoint);
			host.remove();
		},
	};
}
