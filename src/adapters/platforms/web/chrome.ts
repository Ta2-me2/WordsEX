import { effect } from "@preact/signals";
import { browser } from "#imports";
import { t } from "../../../core/i18n";
import { followFullscreen } from "../../../core/overlay/fullscreen";
import { isolate } from "../../../core/overlay/power";
import type { PlayerChrome } from "../../../core/ports";
import { insetOf, watchInset } from "../controls-inset";
import { type FoundPlayer, isFullscreenLabel } from "./players";

// Кнопка Words EX и панель чужого плеера (этап Л4, SPEC F15, DECISIONS п. 220, 223). Кнопка встаёт в
// панель перед кнопкой полного экрана: у известных плееров — по правилу, у остальных — по подписи
// кнопки («fullscreen», «полноэкранный»). Не нашли — плавающая справа посередине плеера, видна
// после движения мыши, сворачивается в язычок (Л6c). Размер значка — по соседним кнопкам. Отступ плашки — только у известных.

export interface WebChrome extends PlayerChrome {
	/** Главное видео переехало в другой плеер: кнопка и замеры — за ним. */
	moveTo(found: FoundPlayer): void;
	/** Кадр перестал быть главным (Л4b): кнопки не видно. */
	setHidden(hidden: boolean): void;
	/** Снять кнопку, наблюдателей, таймеры и слушатели (Л8). */
	destroy(): void;
}

const FLOAT_HIDE_MS = 2500;
const BUTTON_STYLE =
	"display:inline-flex;align-items:center;justify-content:center;cursor:pointer;background:none;border:0;padding:0;color:#fff";
// Сбоку посередине (Л6c, DECISIONS п. 236): там у плееров обычно пусто.
const FLOAT_STYLE =
	"position:absolute;top:50%;right:12px;transform:translateY(-50%);z-index:2147483646;width:40px;height:40px;border-radius:8px;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;opacity:0;transition:opacity .2s;pointer-events:auto;cursor:pointer";
/** Язычок свёрнутой кнопки у правого края. */
const TAB_STYLE =
	"position:absolute;top:50%;right:0;transform:translateY(-50%);z-index:2147483646;width:8px;height:44px;border-radius:4px 0 0 4px;background:rgba(255,255,255,.35);display:flex;opacity:0;transition:opacity .2s;pointer-events:auto;cursor:pointer";
/** «–» на углу кнопки: нажимается 24×24, видно кружок 16 px. Заходит на кнопку — путь без разрыва. */
const HIDE_STYLE =
	"position:absolute;top:-12px;left:-12px;width:24px;height:24px;cursor:pointer;display:none";
const HIDE_DOT_STYLE =
	"position:absolute;inset:4px;border-radius:50%;background:#333;color:#ddd;font:500 12px/16px system-ui,sans-serif;text-align:center";
/** Значок записи под боковой кнопкой: её высота и зазор. */
const CHIP_BELOW_PX = 48;

/** Хост сайта, а не плеера: у кадра чужого плеера — верхняя страница (`ancestorOrigins`). */
function siteHost(): string {
	const origins = location.ancestorOrigins;
	const top = origins?.length ? origins[origins.length - 1] : undefined;
	if (top) {
		try {
			return new URL(top).hostname;
		} catch {}
	}
	return location.hostname;
}

/** Боковая кнопка свёрнута в язычок на этом сайте (Л6c). */
export const sideHiddenKey = (host: string) => `words-ex:side-hidden:${host}`;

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
/** Кнопка не выше этого — без полей, значок в ней во всю высоту. */
const TIGHT_BUTTON_PX = 28;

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
		const own = icon && icon.height <= box.height ? icon.height : 0;
		// Кнопка размером с сам значок, без полей (dexterfan, video.js со своей обложкой: 23×16) —
		// значок во всю её высоту; иначе вышел бы вдвое мельче соседей (п. 247).
		const tight = box.height <= TIGHT_BUTTON_PX || own >= box.height * 0.9;
		px = Math.round(
			(tight
				? box.height
				: Math.min(box.height * 0.8, Math.max(own, box.height * 0.5))) * 1.1,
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
	let chipShift = (_px: number) => {};
	let reportChip = () => {};
	const disposers: (() => void)[] = [];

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
		disposers.push(() => {
			mutations.disconnect();
			resize.disconnect();
		});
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
		destroy() {
			for (const dispose of disposers.splice(0)) dispose();
		},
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
			const hideButton = document.createElement("span");
			hideButton.id = "words-ex-float-hide";
			hideButton.setAttribute("role", "button");
			hideButton.style.cssText = HIDE_STYLE;
			const hideDot = document.createElement("span");
			hideDot.style.cssText = HIDE_DOT_STYLE;
			hideDot.textContent = "–";
			hideButton.append(hideDot);
			disposers.push(
				effect(() => {
					const label = t("Hide button");
					hideButton.title = label;
					hideButton.setAttribute("aria-label", label);
				}),
			);
			float.append(hideButton);
			let hiddenFrame = false;
			let collapsed = false;
			let over = false;
			const key = sideHiddenKey(siteHost());
			const side = () => float.isConnected && !hiddenFrame;
			// Свёрнутый язычок прячет только кнопку сбоку (п. 247): в панели плеера кнопка видна всегда.
			const showButton = () => {
				const inFloat = button.parentElement === float;
				button.style.display =
					hiddenFrame || (collapsed && inFloat) ? "none" : "inline-flex";
			};
			reportChip = () => chipShift(side() && !collapsed ? CHIP_BELOW_PX : 0);
			// Плеер меняет разметку постоянно (этап 33): пока мышь на кнопке, «–» остаётся.
			const showHide = () => {
				hideButton.style.display = over && !collapsed ? "block" : "none";
			};
			const applyCollapsed = () => {
				const opacity = float.style.opacity;
				float.style.cssText = collapsed ? TAB_STYLE : FLOAT_STYLE;
				float.style.opacity = opacity || "0";
				if (hiddenFrame) float.style.display = "none";
				float.dataset.collapsed = String(collapsed);
				showButton();
				showHide();
				reportChip();
			};
			const setCollapsed = (next: boolean) => {
				collapsed = next;
				applyCollapsed();
				void browser.storage.local.set({ [key]: next }).catch(() => undefined);
			};
			void browser.storage.local
				.get(key)
				.then((stored) => {
					if (stored[key] === true && !collapsed) {
						collapsed = true;
						applyCollapsed();
					}
				})
				.catch(() => undefined);
			hideButton.addEventListener("click", (event) => {
				event.stopPropagation();
				setCollapsed(true);
			});
			float.addEventListener("click", () => {
				if (collapsed) setCollapsed(false);
			});
			hide = (hidden) => {
				hiddenFrame = hidden;
				showButton();
				float.style.display = hidden ? "none" : "flex";
				reportChip();
			};
			isolate(float);
			disposers.push(followFullscreen(float, () => found.root));

			let hideTimer: ReturnType<typeof setTimeout> | undefined;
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
				showHide();
				show();
			});
			float.addEventListener("pointerleave", () => {
				over = false;
				showHide();
				show();
			});
			// Убрали из-под мыши — `pointerleave` может не прийти, и кнопка осталась бы видимой навсегда.
			const removeFloat = () => {
				float.remove();
				if (!over) return;
				over = false;
				showHide();
				show();
			};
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
					showButton();
					fitTo(anchor);
					removeFloat();
					reportChip();
					return;
				}
				fitTo(null);
				if (button.parentElement !== float) float.prepend(button);
				// В полноэкранном режиме обёртку держит `followFullscreen`.
				// Сайт убрал плеер из страницы — обёртка в нём, но не в документе: вставлять снова нельзя,
				// вставка будит этого же наблюдателя, и страница зависает (Л8).
				if (!float.isConnected && float.parentElement !== found.root)
					found.root.append(float);
				applyCollapsed();
			};
			// Плеер дорисовывает панель позже или перерисовывает её: кнопка возвращается.
			const observer = new MutationObserver(place);
			const watch = () => {
				observer.disconnect();
				observer.observe(found.root, { childList: true, subtree: true });
				listenMouse();
				place();
			};
			disposers.push(() => {
				observer.disconnect();
				resize.disconnect();
				clearTimeout(hideTimer);
				shownRoot?.removeEventListener("mousemove", show);
				button.remove();
				float.remove();
			});
			replace = () => {
				button.remove();
				removeFloat();
				watch();
			};
			watch();
		},
		onChipShift(cb) {
			chipShift = cb;
			reportChip();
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
