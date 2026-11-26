import { followFullscreen } from "../../../core/overlay/fullscreen";
import { isolate } from "../../../core/overlay/power";
import type { PlayerChrome } from "../../../core/ports";
import { insetOf, watchInset } from "../controls-inset";
import { type FoundPlayer, isFullscreenLabel } from "./players";

// Кнопка Words EX и панель чужого плеера (этап Л4, SPEC F15, DECISIONS п. 220, 223). Кнопка встаёт в
// панель перед кнопкой полного экрана: у известных плееров — по правилу, у остальных — по подписи
// кнопки («fullscreen», «полноэкранный»). Не нашли — плавающая справа над панелью плеера, видна
// после движения мыши. Размер значка — по соседним кнопкам. Отступ плашки — только у известных.

export interface WebChrome extends PlayerChrome {
	/** Главное видео переехало в другой плеер: кнопка и замеры — за ним. */
	moveTo(found: FoundPlayer): void;
	/** Кадр перестал быть главным (Л4b): кнопки не видно. */
	setHidden(hidden: boolean): void;
}

const FLOAT_HIDE_MS = 2500;
const BUTTON_STYLE =
	"display:inline-flex;align-items:center;justify-content:center;cursor:pointer;background:none;border:0;padding:0;color:#fff";
const FLOAT_STYLE =
	"position:absolute;bottom:72px;right:12px;z-index:2147483646;width:40px;height:40px;border-radius:8px;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;opacity:0;transition:opacity .2s;pointer-events:auto";

/** Подпись элемента: `aria-label`, `title`, классы и `data-*` — по ним узнаём кнопку полного экрана. */
function labelOf(el: Element): string {
	const data = el instanceof HTMLElement ? Object.values(el.dataset) : [];
	return [
		el.getAttribute("aria-label"),
		el.getAttribute("title"),
		// У `svg` `className` — не строка: класс берём атрибутом.
		el.getAttribute("class"),
		...data,
	]
		.filter(Boolean)
		.join(" ");
}

const CANDIDATES =
	"button,[role=button],[aria-label],[title],[class*=full i],[data-plyr]";

/**
 * Кнопка полного экрана незнакомого плеера: подпись про полный экран, в нижней трети корня; из
 * нескольких — самая правая. Встаём перед ней, только если её панель — поток или flex: у плееров с
 * кнопками в `position: absolute` наша кнопка встала бы куда попало.
 */
function genericAnchor(root: HTMLElement): HTMLElement | null {
	const box = root.getBoundingClientRect();
	let best: { el: HTMLElement; right: number } | null = null;
	for (const el of root.querySelectorAll<HTMLElement>(CANDIDATES)) {
		if (el.closest("#words-ex-float, #words-ex-button")) continue;
		if (!isFullscreenLabel(labelOf(el))) continue;
		// Подпись бывает у значка внутри кнопки (живая проверка 26.11.2026, myflixerz): встаём
		// перед самой кнопкой, а не внутрь неё.
		const button = el.closest<HTMLElement>("button,[role=button]");
		const target = button && root.contains(button) ? button : el;
		const r = target.getBoundingClientRect();
		if (r.width <= 0 || r.height <= 0) continue;
		if (r.top + r.height / 2 < box.top + (box.height * 2) / 3) continue;
		if (!best || r.right > best.right) best = { el: target, right: r.right };
	}
	const el = best?.el;
	if (!el?.parentElement) return null;
	const position = getComputedStyle(el).position;
	return position === "absolute" || position === "fixed" ? null : el;
}

/**
 * Значок — по соседям (живая проверка 26.11.2026: в панели video.js он был мельче соседних).
 * Размер — значок соседней кнопки, не меньше половины её высоты и не больше 0,8; залитый квадрат
 * логотипа рядом с контурными значками кажется мельче — на 10 % крупнее. Поле — без полей логотипа.
 */
function fitIcon(
	button: HTMLElement,
	anchor: HTMLElement | null,
	size?: number,
) {
	const svg = button.querySelector("svg");
	if (!svg) return;
	let px = size ?? 24;
	if (anchor) {
		const box = anchor.getBoundingClientRect();
		const icon = anchor
			.querySelector("svg, img, [class*=icon]")
			?.getBoundingClientRect();
		const own = icon && icon.height < box.height ? icon.height : 0;
		px = Math.round(
			Math.min(box.height * 0.8, Math.max(own, box.height * 0.5)) * 1.1,
		);
		button.style.height = `${Math.round(box.height)}px`;
		button.style.minWidth = `${Math.round(Math.max(box.width, px))}px`;
	}
	if (px <= 0) return;
	svg.setAttribute("viewBox", "2.5 2.5 19 19");
	svg.setAttribute("width", String(px));
	svg.setAttribute("height", String(px));
	svg.style.overflow = "visible";
}

export function createWebChrome(initial: FoundPlayer): WebChrome {
	let found = initial;
	let replace = () => {};
	let reinset = () => {};
	let reask = () => {};
	let hide = (_hidden: boolean) => {};

	/** Замер панели: сразу и при каждой смене классов, разметки и размера корня. */
	function watchBar(
		measure: () => number,
		cb: (inset: number) => void,
	): () => void {
		// -1 — у плеера нет известной панели: ничего не сообщаем, плашка там, где её поставили (27f).
		const changed = watchInset(measure, (px) => {
			if (px >= 0) cb(px);
		});
		const mutations = new MutationObserver(changed);
		const resize = new ResizeObserver(changed);
		return () => {
			mutations.disconnect();
			resize.disconnect();
			mutations.observe(found.root, {
				attributes: true,
				attributeFilter: ["class"],
				childList: true,
				subtree: true,
			});
			resize.observe(found.root);
			changed();
		};
	}

	return {
		setHidden: (hidden) => hide(hidden),
		moveTo(next) {
			found = next;
			replace();
			reinset();
			reask();
		},
		placeButton(button) {
			button.style.cssText = BUTTON_STYLE;
			const float = document.createElement("div");
			float.id = "words-ex-float";
			float.style.cssText = FLOAT_STYLE;
			hide = (hidden) => {
				button.style.display = hidden ? "none" : "inline-flex";
				float.style.display = hidden ? "none" : "flex";
			};
			isolate(float);
			followFullscreen(float, () => found.root);

			let hideTimer: ReturnType<typeof setTimeout> | undefined;
			let over = false;
			const show = () => {
				float.style.opacity = "1";
				clearTimeout(hideTimer);
				if (!over)
					hideTimer = setTimeout(() => {
						float.style.opacity = "0";
					}, FLOAT_HIDE_MS);
			};
			float.addEventListener("pointerenter", () => {
				over = true;
				show();
			});
			float.addEventListener("pointerleave", () => {
				over = false;
				show();
			});
			let shownRoot: HTMLElement | null = null;
			const listenMouse = () => {
				if (shownRoot === found.root) return;
				shownRoot?.removeEventListener("mousemove", show);
				shownRoot = found.root;
				shownRoot.addEventListener("mousemove", show);
			};

			// Панель меняет размер (полный экран) — значок следом за соседями.
			let fitted: HTMLElement | null = null;
			const resize = new ResizeObserver(() => fitIcon(button, fitted));
			const fitTo = (anchor: HTMLElement | null) => {
				if (fitted === anchor) return;
				if (fitted) resize.unobserve(fitted);
				fitted = anchor;
				if (anchor) resize.observe(anchor);
				else {
					button.style.height = "";
					button.style.minWidth = "";
				}
				fitIcon(button, anchor, anchor ? undefined : 26);
			};
			const place = () => {
				const rule = found.rule?.button;
				const anchor = rule
					? found.root.querySelector<HTMLElement>(rule.before)
					: genericAnchor(found.root);
				if (anchor) {
					if (anchor.previousElementSibling !== button) {
						for (const c of rule?.className.split(/\s+/) ?? [])
							if (c) button.classList.add(c);
						anchor.before(button);
					}
					fitTo(anchor);
					float.remove();
					return;
				}
				fitTo(null);
				if (button.parentElement !== float) float.append(button);
				// В полноэкранном режиме обёртку держит `followFullscreen`.
				if (!float.isConnected) found.root.append(float);
			};
			// Плеер дорисовывает панель позже или перерисовывает её: кнопка возвращается.
			const observer = new MutationObserver(place);
			const watch = () => {
				observer.disconnect();
				observer.observe(found.root, { childList: true, subtree: true });
				listenMouse();
				place();
			};
			replace = () => {
				button.remove();
				float.remove();
				watch();
			};
			watch();
		},
		onControls(cb) {
			const update = watchBar(() => {
				const controls = found.rule?.controls;
				if (!controls) return -1;
				if (found.root.matches(controls.hiddenWhen)) return 0;
				return insetOf(found.root, found.root.querySelector(controls.bar));
			}, cb);
			reinset = update;
			update();
		},
		// Плашки — над панелью; при её автоскрытии не прыгают (как у YouTube).
		onAskSpace(cb) {
			const update = watchBar(() => {
				const controls = found.rule?.controls;
				return controls
					? insetOf(found.root, found.root.querySelector(controls.bar))
					: -1;
			}, cb);
			reask = update;
			update();
		},
	};
}
