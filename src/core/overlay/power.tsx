import { effect, type Signal, signal } from "@preact/signals";
import { render } from "preact";
import type { Mode } from "../navigation";
import type { TabState } from "../tab-state";
import type { PackState, TranslationControl } from "../translate-runner";
import type { Display } from "../translation";
import { CONFIRM_STYLE, ConfirmBar, confirmText } from "./confirm";
import { followFullscreen } from "./fullscreen";

const STYLE = `
:host { position: absolute; inset: 0; pointer-events: none; z-index: 70; }
.menu {
	position: absolute; pointer-events: auto; min-width: 200px; padding: 6px;
	border-radius: 8px; background: rgba(28, 28, 28, 0.94); color: #fff;
	font: 500 14px/1.3 system-ui, sans-serif; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.5);
	transform: translateX(-50%); overflow-y: auto; box-sizing: border-box; z-index: 2;
}
button {
	all: unset; box-sizing: border-box; display: flex; width: 100%; align-items: center;
	justify-content: space-between; gap: 12px; padding: 8px 10px; border-radius: 4px; cursor: pointer;
}
button:hover { background: rgba(255, 255, 255, 0.12); }
button[aria-disabled="true"] { opacity: 0.4; cursor: default; }
button[aria-disabled="true"]:hover { background: none; }
.switch { width: 28px; height: 16px; border-radius: 8px; background: #666; position: relative; }
.switch::after {
	content: ""; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px;
	border-radius: 50%; background: #fff; transition: left 0.15s;
}
[aria-checked="true"] .switch { background: #e50914; }
[aria-checked="true"] .switch::after { left: 14px; }
.radio { width: 14px; text-align: center; }
.label { padding: 6px 10px 2px; opacity: 0.6; font-size: 12px; }
hr { border: none; border-top: 1px solid rgba(255, 255, 255, 0.15); margin: 4px 0; }
kbd { font: inherit; opacity: 0.6; }
.status { padding: 6px 10px; opacity: 0.7; font-size: 13px; }
.question { padding: 6px 10px 2px; font-size: 13px; }
${CONFIRM_STYLE}`;

const MODES: { mode: Mode; label: string; key?: string }[] = [
	{ mode: "hear", label: "На слух" },
	{ mode: "always", label: "Всегда", key: "H" },
];

// Способ показа перевода в «всегда» (F2); до этапа 27 выбирается здесь.
const DISPLAYS: { display: Display; label: string }[] = [
	{ display: "open", label: "Открыт" },
	{ display: "blur", label: "Размыт" },
	{ display: "hidden", label: "Скрыт" },
];

function Radio({
	id,
	checked,
	disabled,
	label,
	hint,
	onPick,
}: {
	id: string;
	checked: boolean;
	disabled: boolean;
	label: string;
	hint?: string;
	onPick(): void;
}) {
	return (
		<button
			type="button"
			role="menuitemradio"
			data-testid={id}
			aria-checked={checked}
			aria-disabled={disabled}
			onClick={() => {
				if (!disabled) onPick();
			}}
		>
			<span>
				<span class="radio">{checked ? "●" : "○"}</span> {label}
			</span>
			{hint && <kbd>{hint}</kbd>}
		</button>
	);
}

type TranslationUi = Pick<
	TranslationControl,
	"status" | "gesture" | "answer"
> & {
	display: Signal<Display>;
};

// Что с переводчиком (F14): языковой пакет Chrome или ключ облачного провайдера.
function packText(state: PackState): string {
	switch (state.kind) {
		case "checking":
			return "Перевод: проверяем…";
		case "unavailable":
			return "Перевод недоступен в этом браузере";
		case "needs-download":
			return "Перевод: нужен языковой пакет";
		case "downloading":
			return `Перевод: скачивается ${Math.round(state.progress * 100)} %`;
		case "ready":
			return state.by ? `Перевод: ${state.by}` : "Перевод готов";
		case "needs-key":
			return `Перевод: нужен ключ ${state.vendor ?? "провайдера"} в настройках`;
		case "bad-key":
			return `Перевод: ключ ${state.vendor ?? "провайдера"} не подошёл`;
		case "confirm":
			return confirmText(state);
	}
}

function TranslatorStatus({ translation }: { translation: TranslationUi }) {
	const state = translation.status.value;
	// Тот же вопрос, что на плашке поверх плеера: в меню он остаётся, пока не ответил.
	if (state.kind === "confirm")
		return (
			<>
				<div class="question" data-testid="translator-status">
					{packText(state)}
				</div>
				<button
					type="button"
					role="menuitem"
					data-testid="menu-confirm-yes"
					onClick={() => translation.answer(true)}
				>
					<span>Да, через {state.by}</span>
				</button>
				<button
					type="button"
					role="menuitem"
					data-testid="menu-confirm-no"
					onClick={() => translation.answer(false)}
				>
					<span>Нет, бесплатно (Chrome)</span>
				</button>
			</>
		);
	if (state.kind === "needs-download")
		return (
			<button
				type="button"
				role="menuitem"
				data-testid="translator-download"
				onClick={() => translation.gesture()}
			>
				<span>Скачать перевод en→ru</span>
			</button>
		);
	return (
		<div class="status" data-testid="translator-status">
			{packText(state)}
		</div>
	);
}

function Menu({
	tab,
	at,
	translation,
}: {
	tab: TabState;
	at: { left: number; bottom: number; maxHeight: number };
	translation?: TranslationUi;
}) {
	const on = tab.enabled.value;
	return (
		<div
			class="menu"
			role="menu"
			style={{
				left: `${at.left}px`,
				bottom: `${at.bottom}px`,
				maxHeight: `${at.maxHeight}px`,
			}}
		>
			<button
				type="button"
				role="menuitemcheckbox"
				data-testid="power"
				aria-checked={on}
				onClick={() => {
					tab.enabled.value = !on;
				}}
			>
				<span>Words EX</span>
				<span class="switch" />
			</button>
			<hr />
			{MODES.map(({ mode, label, key }) => (
				<Radio
					key={mode}
					id={`mode-${mode}`}
					checked={tab.mode.value === mode}
					disabled={!on}
					label={label}
					hint={key}
					onPick={() => {
						tab.mode.value = mode;
					}}
				/>
			))}
			{translation && (
				<>
					<hr />
					<div class="label">Перевод в «всегда»</div>
					{DISPLAYS.map(({ display, label }) => (
						<Radio
							key={display}
							id={`display-${display}`}
							checked={translation.display.value === display}
							disabled={!on}
							label={label}
							onPick={() => {
								translation.display.value = display;
							}}
						/>
					))}
					<hr />
					<TranslatorStatus translation={translation} />
				</>
			)}
		</div>
	);
}

// Вопрос о платном переводе поверх плеера: только пока включено и ответа нет.
function Ask({
	tab,
	translation,
}: {
	tab: TabState;
	translation: TranslationUi;
}) {
	const state = translation.status.value;
	if (!tab.enabled.value || state.kind !== "confirm") return null;
	return (
		<ConfirmBar
			state={state}
			onAnswer={(yes) => translation.answer(yes)}
			onClose={() => {
				tab.enabled.value = false;
			}}
		/>
	);
}

// Значок: «EX» в рамке, во включённом состоянии рамка залита.
const ICON = `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none">
<rect x="1.5" y="5.5" width="21" height="13" rx="3" stroke="currentColor" stroke-width="2"/>
<text x="12" y="15.4" text-anchor="middle" font-size="8.5" font-weight="700" font-family="system-ui, sans-serif" fill="currentColor">EX</text>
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

function isolate(el: HTMLElement) {
	for (const type of SWALLOWED)
		el.addEventListener(type, (event) => {
			event.stopPropagation();
			// Без фокуса на кнопке: иначе Пробел «нажмёт» её ещё раз.
			if (type === "mousedown") event.preventDefault();
		});
}

/**
 * Кнопка Words EX с меню: вкл/выкл и режим (F2). Куда поставить кнопку, решает платформа
 * (`PlayerChrome`); меню живёт в контейнере плеера и уезжает в полноэкранный режим.
 */
export function mountPowerMenu(
	initial: HTMLElement,
	tab: TabState,
	translation?: TranslationUi,
	/** CSS-высота вопроса о платном переводе над низом плеера: выше панели и кнопок сайта. */
	askBottom?: string,
): { button: HTMLButtonElement; moveTo(container: HTMLElement): void } {
	let container = initial;
	const button = document.createElement("button");
	button.type = "button";
	button.id = "words-ex-button";
	button.tabIndex = -1;
	button.title = "Words EX";
	button.setAttribute("aria-label", "Words EX");
	button.setAttribute("aria-haspopup", "menu");
	button.innerHTML = ICON;
	const rect = button.querySelector("rect");
	const text = button.querySelector("text");
	effect(() => {
		const on = tab.enabled.value;
		button.setAttribute("aria-pressed", String(on));
		rect?.setAttribute("fill", on ? "currentColor" : "none");
		text?.setAttribute("fill", on ? "#000" : "currentColor");
	});

	const host = document.createElement("div");
	host.id = "words-ex-menu";
	if (askBottom) host.style.setProperty("--words-ex-ask-bottom", askBottom);
	const root = host.attachShadow({ mode: "open" });
	const style = document.createElement("style");
	style.textContent = STYLE;
	const mountPoint = document.createElement("div");
	root.append(style, mountPoint);
	container.append(host);
	followFullscreen(host, () => container);
	isolate(host);
	isolate(button);

	// Где открыто меню: над кнопкой, в координатах host.
	const at = signal<{
		left: number;
		bottom: number;
		maxHeight: number;
	} | null>(null);
	const open = () => {
		const b = button.getBoundingClientRect();
		const h = host.getBoundingClientRect();
		at.value = {
			left: Math.min(
				Math.max(b.left + b.width / 2 - h.left, 110),
				h.width - 110,
			),
			bottom: h.bottom - b.top + 8,
			// Маленький плеер (мини-плеер, узкое окно): меню не вылезает за его верх, а прокручивается.
			maxHeight: Math.max(b.top - h.top - 16, 120),
		};
	};
	effect(() => {
		const where = at.value;
		button.setAttribute("aria-expanded", String(!!where));
		render(
			// Меню — после плашки и выше её: открытое по клику должно быть сверху уведомления.
			<>
				{translation && <Ask tab={tab} translation={translation} />}
				{where && <Menu tab={tab} at={where} translation={translation} />}
			</>,
			mountPoint,
		);
	});
	button.addEventListener("click", () => {
		// Клик — жест пользователя: языковой пакет можно качать только сейчас (F14).
		translation?.gesture();
		if (at.value) at.value = null;
		else open();
	});
	// Закрыть кликом мимо меню и Escape.
	document.addEventListener(
		"pointerdown",
		(event) => {
			const path = event.composedPath();
			if (at.value && !path.includes(host) && !path.includes(button))
				at.value = null;
		},
		true,
	);
	window.addEventListener(
		"keydown",
		(event) => {
			if (at.value && event.key === "Escape") at.value = null;
		},
		true,
	);
	return {
		button,
		// Сайт заменил контейнер плеера: меню переезжает за ним, открытое — закрывается.
		moveTo(next) {
			container = next;
			at.value = null;
			if (!document.fullscreenElement?.contains(host)) next.append(host);
		},
	};
}
