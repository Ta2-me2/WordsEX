import type { PlayerChrome } from "../../../core/ports";
import { insetOf, watchInset } from "../controls-inset";

// Наш значок нарисован в поле 24×24. Размер значков YouTube задаёт атрибутами svg:
// в новом интерфейсе 24×24 (живая страница 26.10.2026), в старом — 36×36 на 100%.
// Берём атрибуты у соседа и центрируем наше поле в его viewBox.
function fitIcon(button: HTMLElement, right: Element) {
	const svg = button.querySelector("svg");
	// Не первый попавшийся: у кнопки Expand поле 32×32.
	const like = right.querySelector(
		".ytp-subtitles-button svg, .ytp-settings-button svg",
	);
	const box = like?.getAttribute("viewBox")?.split(/\s+/).map(Number);
	if (!svg || !like || box?.length !== 4) return;
	const size = Math.max(box[2] ?? 24, box[3] ?? 24);
	const width = like.getAttribute("width") ?? "24";
	const height = like.getAttribute("height") ?? "24";
	// Логотип — залитый квадрат: того же размера, что контурные значки соседей, он кажется мельче
	// (живая проверка 06.11.2026). Размер элемента — как у соседей, иначе YouTube ставит его криво;
	// крупнее — за счёт поля: логотип (2.5…21.5) на всё поле, рамка «только это видео» — за краем.
	if (size <= 24) {
		svg.setAttribute("viewBox", "2.5 2.5 19 19");
		svg.setAttribute("width", width);
		svg.setAttribute("height", height);
		svg.style.overflow = "visible";
		return;
	}
	// Старый интерфейс: значки 36×36 растянуты на всю кнопку — логотип чуть крупнее их рисунка.
	const view = Math.round(size * 7.9) / 10;
	const pad = Math.round((12 - view / 2) * 10) / 10;
	svg.setAttribute("viewBox", `${pad} ${pad} ${view} ${view}`);
	svg.setAttribute("width", width);
	svg.setAttribute("height", height);
}

// Подсказка — на столько выше кнопки и не ближе этого к краю плеера (живая страница 27.10.2026).
const TOOLTIP_GAP = 22;
const TOOLTIP_EDGE = 12;
// Уход мыши не на кнопку плеера — затухание, как у YouTube: его же переход opacity,
// через ~140 мс подсказки уже нет (замер на живой странице 27.10.2026).
const TOOLTIP_FADE = "opacity 0.2s cubic-bezier(0.05, 0, 0, 1)";
const TOOLTIP_FADE_MS = 140;

function el(className: string, tag = "div"): HTMLElement {
	const node = document.createElement(tag);
	node.className = className;
	return node;
}

/**
 * Подсказка над кнопкой в стиле YouTube (этап 3c): название и клавиша в рамке. Это своя копия
 * `.ytp-tooltip` с той же разметкой — стили берёт у YouTube. Общий элемент YouTube брать нельзя:
 * он создаётся только при наведении на его кнопки, прячется его таймерами через ~100 мс после
 * ухода с соседней кнопки и плавно съезжает (`transition: top`). Своя ведёт себя как подсказки
 * кнопок плеера: появляется сразу; на соседнюю кнопку — исчезает сразу, в другую сторону —
 * коротко затухает. Текст — `aria-label`, клавиша — `aria-keyshortcuts`.
 */
export function attachYoutubeTooltip(player: HTMLElement, button: HTMLElement) {
	const tip = el("ytp-tooltip ytp-bottom");
	tip.id = "words-ex-tooltip";
	tip.dataset.layer = "4";
	tip.setAttribute("aria-hidden", "true");
	tip.style.display = "none";
	tip.style.transition = "none";
	const bottom = el("ytp-tooltip-bottom-text");
	const text = el("ytp-tooltip-text", "span");
	const key = el("ytp-tooltip-keyboard-shortcut");
	bottom.append(text, key);
	const wrapper = el("ytp-tooltip-text-wrapper");
	wrapper.append(bottom);
	tip.append(wrapper);

	let hovered = false;
	let fading: ReturnType<typeof setTimeout> | undefined;
	const reset = () => {
		clearTimeout(fading);
		tip.style.transition = "none";
		tip.style.opacity = "";
	};
	const show = () => {
		hovered = true;
		reset();
		if (!player.contains(tip)) player.append(tip);
		text.textContent = button.getAttribute("aria-label") ?? "Words EX";
		const shortcut = button.getAttribute("aria-keyshortcuts") ?? "";
		key.textContent = shortcut.toUpperCase();
		key.style.display = shortcut ? "" : "none";
		tip.style.display = "";
		// В CSS YouTube подсказка прозрачна, пока у неё `aria-hidden="true"`.
		tip.removeAttribute("aria-hidden");
		const box = player.getBoundingClientRect();
		const at = button.getBoundingClientRect();
		const left = Math.min(
			Math.max(
				at.left + at.width / 2 - box.left - tip.offsetWidth / 2,
				TOOLTIP_EDGE,
			),
			box.width - tip.offsetWidth - TOOLTIP_EDGE,
		);
		tip.style.left = `${left}px`;
		tip.style.top = `${at.top - box.top - tip.offsetHeight - TOOLTIP_GAP}px`;
	};
	const hide = (event: MouseEvent) => {
		hovered = false;
		reset();
		const to = event.relatedTarget;
		// На соседнюю кнопку плеера — сразу: у неё своя подсказка, YouTube покажет её без паузы.
		if (to instanceof Element && to.closest(".ytp-button")) {
			tip.style.display = "none";
			tip.setAttribute("aria-hidden", "true");
			return;
		}
		tip.style.transition = TOOLTIP_FADE;
		tip.style.opacity = "0";
		fading = setTimeout(() => {
			tip.style.display = "none";
			tip.setAttribute("aria-hidden", "true");
			reset();
		}, TOOLTIP_FADE_MS);
	};
	button.addEventListener("mouseenter", show);
	button.addEventListener("mouseleave", hide);
	// Нажатие меняет состояние — подсказка показывает новое.
	button.addEventListener("click", () => {
		if (hovered) show();
	});
}

/** Кнопка Words EX — крайняя справа в панели плеера, после полноэкранного режима (F2, этап 27). */
export function createYoutubeChrome(player: HTMLElement): PlayerChrome {
	return {
		placeButton(button) {
			button.classList.add("ytp-button");
			attachYoutubeTooltip(player, button);
			const place = () => {
				if (player.contains(button)) return;
				const right = player.querySelector(".ytp-right-controls");
				if (!right) return;
				fitIcon(button, right);
				const anchor = right.querySelector(".ytp-fullscreen-button");
				if (anchor) anchor.after(button);
				else right.append(button);
			};
			place();
			// YouTube перерисовывает панель (смена видео, мини-плеер) — возвращаем кнопку.
			new MutationObserver(place).observe(player, {
				childList: true,
				subtree: true,
			});
		},
		// Панель прячется классом `ytp-autohide` на плеере; на весь экран она выше.
		onControls(cb) {
			const changed = watchInset(
				() =>
					player.classList.contains("ytp-autohide")
						? 0
						: insetOf(player, player.querySelector(".ytp-chrome-bottom")),
				cb,
			);
			new MutationObserver(changed).observe(player, {
				attributes: true,
				attributeFilter: ["class"],
			});
			new ResizeObserver(changed).observe(player);
		},
		// Плашки — над панелью, а на весь экран — над полосой лайков и «Поделиться» (27j). Панель
		// при `ytp-autohide` лишь прозрачна: замер тот же, плашка не прыгает.
		onAskSpace(cb) {
			const changed = watchInset(
				() =>
					Math.max(
						insetOf(player, player.querySelector(".ytp-chrome-bottom")),
						insetOf(
							player,
							player.querySelector(".ytp-fullscreen-quick-actions"),
						),
					),
				cb,
			);
			new MutationObserver(changed).observe(player, {
				attributes: true,
				attributeFilter: ["class"],
			});
			new ResizeObserver(changed).observe(player);
		},
	};
}
