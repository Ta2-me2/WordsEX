import { effect, signal } from "@preact/signals";
import { render } from "preact";
import LOGO from "../../assets/logo-96.png?inline";
import type { PowerState } from "../power-state";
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
.ask .progress { opacity: 0.7; font-size: 13px; }
${CONFIRM_STYLE}`;

type TranslationUi = Pick<TranslationControl, "status" | "gesture" | "answer">;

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

/** «Words EX: на слух · только это видео» — подсказка кнопки и вспышка после нажатия. */
function powerText(power: PowerState): string {
	const on = power.enabled.value;
	const temporary = power.temporary.value;
	if (!on)
		return temporary
			? "Words EX выключен для этого видео"
			: "Words EX выключен";
	const mode = power.mode.value === "always" ? "всегда" : "на слух";
	return `Words EX: ${mode}${temporary ? " · только это видео" : ""}`;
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
				<span>Перевод en→ru</span>
				<span class="progress">
					Скачивается {Math.round(state.progress * 100)} %
				</span>
			</div>
		);
	if (state.kind !== "needs-download") return null;
	return (
		<div class="ask" data-testid="download">
			<span>Перевод en→ru: нужен языковой пакет Chrome</span>
			<div class="buttons">
				<button
					type="button"
					class="yes"
					data-testid="download-start"
					// Клик — жест: пакет качается только по нему (F14).
					onClick={() => translation.gesture()}
				>
					Скачать
				</button>
			</div>
		</div>
	);
}

const FLASH_MS = 1500;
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
export function mountPowerButton(
	initial: HTMLElement,
	power: PowerState,
	translation?: TranslationUi,
	/** CSS-высота плашек над низом плеера: выше панели и кнопок сайта. */
	askBottom?: string,
	/** Подсказку над кнопкой рисует сайт (YouTube): системную `title` не ставим. */
	siteTooltip = false,
): {
	button: HTMLButtonElement;
	moveTo(container: HTMLElement): void;
	/** Сообщение поверх плеера на 4 с (F1): субтитров нет или недоступны. */
	notice(text: string): void;
} {
	let container = initial;
	const button = document.createElement("button");
	button.type = "button";
	button.id = "words-ex-button";
	button.tabIndex = -1;
	button.innerHTML = ICON;
	// E — включить только это видео (этап 3c): клавиша в подсказке, как у кнопок YouTube.
	button.setAttribute("aria-keyshortcuts", "e");
	const ring = button.querySelector("rect");
	const logo = button.querySelector("image");
	effect(() => {
		const on = power.enabled.value;
		const temporary = power.temporary.value;
		const label = powerText(power);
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

	const host = document.createElement("div");
	host.id = "words-ex-controls";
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

	// Вспышка с новым состоянием после кнопки или E: значок маленький, режим по нему не видно.
	const flash = signal<string | null>(null);
	let timer: ReturnType<typeof setTimeout> | undefined;
	// Сообщение (F1) не перебивает вспышку режима после клика: ждёт её конца.
	let touching = false;
	let queued: string | null = null;
	const showNotice = (text: string) => {
		flash.value = text;
		clearTimeout(timer);
		timer = setTimeout(() => {
			flash.value = null;
		}, NOTICE_MS);
	};
	let seen = power.touched.peek();
	effect(() => {
		const touched = power.touched.value;
		const label = powerText(power);
		if (touched === seen) return;
		seen = touched;
		flash.value = label;
		touching = true;
		clearTimeout(timer);
		timer = setTimeout(() => {
			touching = false;
			flash.value = null;
			if (queued) showNotice(queued);
			queued = null;
		}, FLASH_MS);
	});

	effect(() => {
		const shown = flash.value;
		render(
			<>
				{translation && <Bars power={power} translation={translation} />}
				{shown && (
					<div class="flash" role="status" data-testid="flash">
						{shown}
					</div>
				)}
			</>,
			mountPoint,
		);
	});
	button.addEventListener("click", () => {
		// Клик — жест пользователя: языковой пакет можно качать только сейчас (F14).
		translation?.gesture();
		power.cycle();
	});
	return {
		button,
		notice(text) {
			if (touching) queued = text;
			else showNotice(text);
		},
		// Сайт заменил контейнер плеера: плашки переезжают за ним.
		moveTo(next) {
			container = next;
			if (!document.fullscreenElement?.contains(host)) next.append(host);
		},
	};
}
