import { type ReadonlySignal, signal } from "@preact/signals";
import type { SettingsStore } from "./display";

// Редактор субтитров (этап 27f): место плашки, размер, шрифт и цвет реплики и перевода.
// Один стиль на все видео и сайты — в `chrome.storage.local`.

export const SUBTITLE_STYLE_KEY = "words-ex:subtitle-style";

export type FontId =
	| "system"
	| "serif"
	| "rounded"
	| "mono"
	| "narrow"
	| "netflix";

/** Жирность, если у шрифта нет своей. */
const DEFAULT_WEIGHT = 500;

export const FONTS: Record<
	FontId,
	{ label: string; family: string; weight?: number }
> = {
	system: { label: "System", family: "system-ui, sans-serif" },
	serif: {
		label: "Serif",
		family: 'Georgia, "Times New Roman", serif',
	},
	rounded: {
		label: "Rounded",
		family:
			'ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", system-ui, sans-serif',
	},
	mono: { label: "Mono", family: "ui-monospace, Menlo, Consolas, monospace" },
	narrow: {
		label: "Narrow",
		family: '"Avenir Next Condensed", "Arial Narrow", system-ui, sans-serif',
	},
	// Этап 33: Netflix Sans — закрытый шрифт, с собой не носим; виден, если его загрузила страница.
	netflix: {
		label: "Netflix",
		family: '"Netflix Sans", "Helvetica Neue", Helvetica, Arial, sans-serif',
		weight: 700,
	},
};

export const fontWeight = (font: FontId): string =>
	String(FONTS[font].weight ?? DEFAULT_WEIGHT);

export const isFontId = (v: unknown): v is FontId =>
	typeof v === "string" && v in FONTS;

/**
 * Фон плашки — общий для реплики и перевода: без фона, без фона с обводкой букв (читается на
 * любом кадре), полупрозрачный (как раньше), чёрный.
 */
export type PlateId = "none" | "outline" | "dim" | "black";

export const PLATES: PlateId[] = ["none", "outline", "dim", "black"];

export const isPlateId = (v: unknown): v is PlateId =>
	typeof v === "string" && (PLATES as string[]).includes(v);

/** Оформление одного блока: реплики или перевода. Цвет — `#rrggbb`. */
export interface TextStyle {
	size: number;
	font: FontId;
	color: string;
}

/**
 * Место плашки — доли плеера: `x` — центр по горизонтали, `y` — низ плашки от низа плеера.
 * Нет — место по умолчанию (по центру над панелью плеера).
 */
export interface CuePlace {
	x: number;
	y: number;
}

/**
 * Размер плашки (27j, просьба пользователя): доли плеера. `w` — ширина: шире — больше слов в
 * строке, буквы те же; растёт в обе стороны от центра. `h` — наименьшая высота: растёт вверх, низ
 * на месте. Нет — по тексту (ширина до 80 % плеера).
 */
export interface CueBox {
	w?: number;
	h?: number;
}

export const BOX_W_MIN = 0.2;
export const BOX_W_MAX = 1;
export const BOX_H_MAX = 0.6;

export interface SubtitleStyle {
	cue: TextStyle;
	ru: TextStyle;
	plate: PlateId;
	place?: CuePlace;
	box?: CueBox;
}

export type Block = "cue" | "ru";

export const SIZE_MIN = 14;
export const SIZE_MAX = 64;

export const DEFAULT_STYLE: SubtitleStyle = {
	cue: { size: 28, font: "system", color: "#ffffff" },
	ru: { size: 22, font: "system", color: "#ffe9a8" },
	plate: "dim",
};

const isHex = (v: unknown): v is string =>
	typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);

const clamp = (n: number, min: number, max: number) =>
	Math.min(max, Math.max(min, n));

function textStyle(raw: unknown, fallback: TextStyle): TextStyle {
	const v = (typeof raw === "object" && raw !== null ? raw : {}) as Record<
		string,
		unknown
	>;
	return {
		size:
			typeof v.size === "number" && Number.isFinite(v.size)
				? clamp(Math.round(v.size), SIZE_MIN, SIZE_MAX)
				: fallback.size,
		font: isFontId(v.font) ? v.font : fallback.font,
		color: isHex(v.color) ? v.color.toLowerCase() : fallback.color,
	};
}

/** Место в пределах плеера: плашка не уезжает за край. */
export function clampPlace(place: CuePlace): CuePlace {
	return { x: clamp(place.x, 0, 1), y: clamp(place.y, 0, 0.95) };
}

/** Размер в пределах: ширина 20–100 %, высота 0–60 %; пустая высота — по тексту. */
export function clampBox(box: CueBox): CueBox | undefined {
	const out: CueBox = {};
	if (typeof box.w === "number" && Number.isFinite(box.w))
		out.w = clamp(box.w, BOX_W_MIN, BOX_W_MAX);
	if (typeof box.h === "number" && Number.isFinite(box.h) && box.h > 0.005)
		out.h = clamp(box.h, 0, BOX_H_MAX);
	return out.w === undefined && out.h === undefined ? undefined : out;
}

/** Стиль без своего места и размера: двойной клик и «Вернуть на место». */
export function withoutLayout(style: SubtitleStyle): SubtitleStyle {
	const { place: _place, box: _box, ...rest } = style;
	return rest;
}

/** Стиль из хранилища: битое и неизвестное — по умолчанию, по полям. */
export function parseStyle(raw: unknown): SubtitleStyle {
	const v = (typeof raw === "object" && raw !== null ? raw : {}) as Record<
		string,
		unknown
	>;
	const place = v.place as Partial<CuePlace> | undefined;
	const box =
		typeof v.box === "object" && v.box !== null
			? clampBox(v.box as CueBox)
			: undefined;
	return {
		cue: textStyle(v.cue, DEFAULT_STYLE.cue),
		ru: textStyle(v.ru, DEFAULT_STYLE.ru),
		plate: isPlateId(v.plate) ? v.plate : DEFAULT_STYLE.plate,
		...(typeof place?.x === "number" &&
			typeof place.y === "number" &&
			Number.isFinite(place.x) &&
			Number.isFinite(place.y) && {
				place: clampPlace({ x: place.x, y: place.y }),
			}),
		...(box && { box }),
	};
}

/** Цвет в HSV: тон 0…360, насыщенность и яркость 0…1. */
export interface Hsv {
	h: number;
	s: number;
	v: number;
}

export function hsvToHex({ h, s, v }: Hsv): string {
	const f = (n: number) => {
		const k = (n + h / 60) % 6;
		const c = v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
		return Math.round(c * 255)
			.toString(16)
			.padStart(2, "0");
	};
	return `#${f(5)}${f(3)}${f(1)}`;
}

export function hexToHsv(hex: string): Hsv {
	const n = Number.parseInt(hex.slice(1), 16);
	const r = ((n >> 16) & 255) / 255;
	const g = ((n >> 8) & 255) / 255;
	const b = (n & 255) / 255;
	const max = Math.max(r, g, b);
	const d = max - Math.min(r, g, b);
	let h = 0;
	if (d) {
		if (max === r) h = ((g - b) / d) % 6;
		else if (max === g) h = (b - r) / d + 2;
		else h = (r - g) / d + 4;
		h *= 60;
		if (h < 0) h += 360;
	}
	return { h, s: max ? d / max : 0, v: max };
}

/**
 * Цвет идиомы в реплике (этап 34): золото. У жёлтых субтитров оно слилось бы с остальным текстом —
 * там оранжевый.
 */
export function idiomColor(cue: string): string {
	const { h, s, v } = hexToHsv(cue);
	const yellow = h >= 40 && h <= 70 && s > 0.4 && v > 0.5;
	return yellow ? "#ff8a1f" : "#ffc83d";
}

export interface SubtitleStyleControl {
	style: ReadonlySignal<SubtitleStyle>;
	/** Меняет сразу на вкладке; в хранилище — чуть погодя, чтобы ползунок не писал на каждый пиксель. */
	set(next: SubtitleStyle): void;
}

const SAVE_MS = 300;

/** Стиль на вкладке: сразу — по умолчанию, сохранённый — как прочитается; чужие правки — на лету. */
export function loadSubtitleStyle(
	store: SettingsStore | null,
	onChange?: (cb: () => void) => void,
): SubtitleStyleControl {
	const style = signal<SubtitleStyle>(DEFAULT_STYLE);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let pending = false;
	const read = () =>
		store
			?.get(SUBTITLE_STYLE_KEY)
			.catch(() => undefined)
			.then((saved) => {
				// Своя правка ещё не записана — не затираем её прочитанным.
				if (!pending) style.value = parseStyle(saved);
			});
	void read();
	onChange?.(() => void read());
	return {
		style,
		set(next) {
			style.value = next;
			if (!store) return;
			pending = true;
			clearTimeout(timer);
			timer = setTimeout(() => {
				void store
					.set(SUBTITLE_STYLE_KEY, style.peek())
					.catch(() => undefined)
					.finally(() => {
						pending = false;
					});
			}, SAVE_MS);
		},
	};
}

// Круг насыщенности и яркости (27g): квадрат S×V, равномерно натянутый на круг (эллиптическое
// отображение Фонга). Углы квадрата — точки края под 45°: белый — слева вверху, полный цвет —
// справа вверху, чёрный — внизу. Координаты круга — от центра, −1…1, `y` вниз.

const INNER = 0.92;

/** Края «прилипают»: чистый белый, чёрный и полный цвет — без охоты за пикселем. */
const snap = (n: number) => (n < 0.04 ? 0 : n > 0.96 ? 1 : n);

/** Точка круга → насыщенность и яркость, без прилипания (для рисования). */
export function diskToSvRaw(x: number, y: number): { s: number; v: number } {
	// Полоса у края (8 %) — сам край: в чистый цвет попадают, не целясь в последний пиксель.
	const r = Math.hypot(x, y) / INNER;
	const u = r > 1 ? x / INNER / r : x / INNER;
	const w = r > 1 ? y / INNER / r : y / INNER;
	const r2 = Math.SQRT2 * 2;
	const sq = (n: number) => Math.sqrt(Math.max(0, n));
	const a =
		0.5 * sq(2 + u * u - w * w + r2 * u) - 0.5 * sq(2 + u * u - w * w - r2 * u);
	const b =
		0.5 * sq(2 - u * u + w * w + r2 * w) - 0.5 * sq(2 - u * u + w * w - r2 * w);
	return {
		s: clamp((a + 1) / 2, 0, 1),
		v: clamp((1 - b) / 2, 0, 1),
	};
}

export function diskToSv(x: number, y: number): { s: number; v: number } {
	const { s, v } = diskToSvRaw(x, y);
	return { s: snap(s), v: snap(v) };
}

export function svToDisk(s: number, v: number): { x: number; y: number } {
	const a = 2 * s - 1;
	const b = 1 - 2 * v;
	return {
		x: INNER * a * Math.sqrt(1 - (b * b) / 2),
		y: INNER * b * Math.sqrt(1 - (a * a) / 2),
	};
}
