import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { t } from "../i18n";
import {
	type Block,
	BOX_H_MAX,
	BOX_W_MAX,
	BOX_W_MIN,
	type CueBox,
	clampBox,
	DEFAULT_STYLE,
	diskToSv,
	diskToSvRaw,
	FONTS,
	type FontId,
	type Hsv,
	hexToHsv,
	hsvToHex,
	PLATES,
	type PlateId,
	SIZE_MAX,
	SIZE_MIN,
	type SubtitleStyle,
	type SubtitleStyleControl,
	svToDisk,
	withoutLayout,
} from "../subtitle-style";
import { isolate } from "./power";

/**
 * Где открыть меню (ПКМ по плашке): у края плеера напротив плашки — меню не закрывает текст,
 * а правки видны сразу. `side` — край, `block` — блок, по которому кликнули.
 */
export interface MenuAt {
	side: "left" | "right";
	block: Block;
}

const EDGE = 12;

/** Ширина плашки «по тексту»: потолок 80 % плеера (`.cue { max-width }`). */
const DEFAULT_WIDTH = 0.8;

export const STYLE_MENU_CSS = `
.menu {
	--accent: #0a84ff; --row: rgba(255, 255, 255, 0.055); --sep: rgba(255, 255, 255, 0.08);
	--text: rgba(255, 255, 255, 0.88); --muted: rgba(255, 255, 255, 0.5);
	position: absolute; z-index: 3; pointer-events: auto; box-sizing: border-box;
	width: 300px; max-height: calc(100% - 24px); overflow-y: auto; overscroll-behavior: contain;
	padding: 14px 14px 12px; border-radius: 14px;
	background: rgba(30, 30, 30, 0.97); border: 0.5px solid rgba(255, 255, 255, 0.12);
	box-shadow: 0 18px 50px rgba(0, 0, 0, 0.55); color: var(--text);
	font: 400 13px/1.3 -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
	text-align: left; user-select: none; -webkit-user-select: none; cursor: default;
	scrollbar-width: none;
}
.menu::-webkit-scrollbar { display: none; }
.menu .title { font-weight: 600; font-size: 13px; color: #fff; margin: 0 2px 10px; }
.menu button {
	all: unset; box-sizing: border-box; cursor: default; text-align: center;
}
/* Сегменты, как NSSegmentedControl: подложка и выбранный — светлее. */
.menu .seg { display: flex; padding: 2px; border-radius: 7px; background: rgba(255, 255, 255, 0.07); }
.menu .seg button { flex: 1; padding: 3px 6px; border-radius: 5px; color: var(--text); font-size: 12px; }
.menu .seg button[aria-pressed="true"], .menu .seg button[aria-selected="true"] {
	background: rgba(255, 255, 255, 0.2); color: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
}
.menu > .seg { margin-bottom: 10px; }
/* Группа строк, как в настройках macOS: подпись слева, контрол справа, тонкие разделители. */
.menu .group { border-radius: 10px; background: var(--row); padding: 0 12px; margin-bottom: 10px; }
.menu .row {
	display: flex; align-items: center; justify-content: space-between; gap: 12px;
	min-height: 34px; border-bottom: 0.5px solid var(--sep);
}
.menu .row:last-child { border-bottom: none; }
.menu .row > span:first-child { flex: none; }
.menu .row .seg { flex: none; }
.menu .num { width: 2.6em; text-align: right; font-variant-numeric: tabular-nums; color: var(--muted); }
.menu .ctl { display: flex; align-items: center; gap: 8px; flex: 1; justify-content: flex-end; }
/* Ползунок macOS: тонкая дорожка, слева — синяя, белая ручка с тенью. */
.menu .slider { position: relative; width: 120px; height: 20px; touch-action: none; }
.menu .track, .menu .fill {
	position: absolute; left: 0; top: 8px; height: 4px; border-radius: 2px;
}
.menu .track { right: 0; background: rgba(255, 255, 255, 0.16); }
.menu .fill { background: var(--accent); }
.menu .knob {
	position: absolute; top: 0; width: 20px; height: 20px; margin-left: -10px; border-radius: 50%;
	background: #fff; box-shadow: 0 0.5px 1px rgba(0, 0, 0, 0.3), 0 1px 4px rgba(0, 0, 0, 0.35);
}
/* Всплывающая кнопка шрифта: текст и стрелки ⌃⌄, список — под ней. */
.menu .popup { position: relative; }
.menu .popup > button { display: flex; align-items: center; gap: 6px; padding: 3px 4px 3px 8px; border-radius: 6px; }
.menu .popup > button:hover { background: rgba(255, 255, 255, 0.08); }
.menu .chev { width: 9px; height: 13px; opacity: 0.7; }
.menu .list {
	position: absolute; right: 0; top: calc(100% + 4px); z-index: 2; min-width: 150px; padding: 5px;
	border-radius: 9px; background: rgba(44, 44, 44, 0.98); border: 0.5px solid rgba(255, 255, 255, 0.14);
	box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
}
.menu .list button { display: flex; align-items: center; width: 100%; padding: 4px 8px; border-radius: 5px; text-align: left; font-size: 13px; }
.menu .list button:hover { background: var(--accent); color: #fff; }
.menu .list .tick { width: 14px; flex: none; font-size: 11px; }
.menu .swatch-dot {
	width: 18px; height: 18px; border-radius: 50%; box-shadow: inset 0 0 0 0.5px rgba(255, 255, 255, 0.4), 0 0 0 0.5px rgba(0, 0, 0, 0.4);
}
.menu .wheel-row { display: flex; justify-content: center; padding: 8px 0; border-bottom: 0.5px solid var(--sep); }
.menu .wheel { position: relative; width: 124px; height: 124px; touch-action: none; }
.menu .ring {
	position: absolute; inset: 0; border-radius: 50%; cursor: crosshair;
	background: conic-gradient(#f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00);
	-webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 15px), #000 calc(100% - 14px));
	mask: radial-gradient(farthest-side, transparent calc(100% - 15px), #000 calc(100% - 14px));
}
.menu .ring-knob, .menu .sv-knob {
	position: absolute; border-radius: 50%; border: 2px solid #fff; box-sizing: border-box;
	box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.5), 0 1px 3px rgba(0, 0, 0, 0.4); pointer-events: none;
}
.menu .ring-knob { width: 16px; height: 16px; margin: -8px 0 0 -8px; }
.menu .sv-knob { width: 12px; height: 12px; margin: -6px 0 0 -6px; }
.menu .sv {
	position: absolute; left: 24px; top: 24px; width: 76px; height: 76px; border-radius: 50%;
	cursor: crosshair; touch-action: none;
}
.menu .sv canvas { display: block; width: 100%; height: 100%; border-radius: 50%; }
.menu .foot { display: flex; align-items: center; gap: 8px; margin-top: 2px; }
.menu .foot .spacer { flex: 1; }
.menu .btn {
	padding: 4px 12px; border-radius: 6px; background: rgba(255, 255, 255, 0.1); color: var(--text);
	font-size: 13px;
}
.menu .btn:hover { background: rgba(255, 255, 255, 0.15); }
.menu .btn:disabled { opacity: 0.35; }
.menu .btn.primary { background: var(--accent); color: #fff; }
.menu .btn.primary:hover { background: #3394ff; }
`;

/** Ползунок без фокуса: клавиши остаются плееру и Words EX, мышь ведёт ручку и за краем. */
function Slider({
	value,
	onChange,
	track,
	testId,
	label,
}: {
	/** 0…1. */
	value: number;
	onChange(value: number): void;
	track?: string;
	testId?: string;
	label: string;
}) {
	const pick = (e: PointerEvent) => {
		const el = e.currentTarget as HTMLElement;
		const box = el.getBoundingClientRect();
		const v = (e.clientX - box.left) / box.width;
		// Концы «прилипают»: 0 и 100 % ловятся без охоты за пикселем.
		onChange(v < 0.02 ? 0 : v > 0.98 ? 1 : v);
	};
	return (
		<div
			class="slider"
			role="slider"
			aria-label={label}
			aria-valuemin={0}
			aria-valuemax={100}
			aria-valuenow={Math.round(value * 100)}
			tabIndex={-1}
			data-testid={testId}
			onPointerDown={(e) => {
				(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
				pick(e);
			}}
			onPointerMove={(e) => {
				if ((e.buttons & 1) === 1) pick(e);
			}}
		>
			<div class="track" style={track ? { background: track } : undefined} />
			{!track && <div class="fill" style={{ width: `${value * 100}%` }} />}
			<div class="knob" style={{ left: `${value * 100}%` }} />
		</div>
	);
}

/**
 * Цвет — два элемента: кольцо — тон, круг внутри — насыщенность (вправо) и яркость (вверх).
 * Белый — край слева вверху, полный цвет — справа вверху, чёрный — внизу.
 */
function ColorWheel({
	color,
	onChange,
}: {
	color: string;
	onChange(color: string): void;
}) {
	// Тон помним сами: у белого и чёрного его нет, и кольцо не должно прыгать на красный.
	const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(color));
	const outer = hexToHsv(color);
	const shown =
		hsvToHex(hsv) === color
			? hsv
			: { ...outer, h: outer.s > 0 && outer.v > 0 ? outer.h : hsv.h };
	const set = (next: Hsv) => {
		setHsv(next);
		onChange(hsvToHex(next));
	};
	const center = (e: PointerEvent) => {
		const el = (e.currentTarget as HTMLElement).parentElement;
		const box = el?.getBoundingClientRect();
		return box
			? {
					dx: e.clientX - (box.left + box.width / 2),
					dy: e.clientY - (box.top + box.height / 2),
				}
			: { dx: 0, dy: 0 };
	};
	const turn = (e: PointerEvent) => {
		const { dx, dy } = center(e);
		const h = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
		// Тон выбирают на белом или чёрном — сразу даём заметный цвет.
		const grey = shown.s < 0.05 || shown.v < 0.05;
		set({ h, s: grey ? 0.6 : shown.s, v: grey ? 1 : shown.v });
	};
	const pick = (e: PointerEvent) => {
		const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
		const half = box.width / 2;
		set({
			h: shown.h,
			...diskToSv(
				(e.clientX - box.left - half) / half,
				(e.clientY - box.top - half) / half,
			),
		});
	};
	const drag = (fn: (e: PointerEvent) => void) =>
		({
			onPointerDown: (e: PointerEvent) => {
				(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
				fn(e);
			},
			onPointerMove: (e: PointerEvent) => {
				if ((e.buttons & 1) === 1) fn(e);
			},
		}) as const;
	const r = 62 - 7.5;
	const rad = (shown.h * Math.PI) / 180;
	const pure = hsvToHex({ h: shown.h, s: 1, v: 1 });
	const knob = svToDisk(shown.s, shown.v);
	return (
		<div class="wheel-row">
			<div class="wheel" data-testid="color-wheel">
				<div class="ring" data-testid="hue-ring" {...drag(turn)} />
				<div
					class="ring-knob"
					style={{
						left: `${62 + r * Math.sin(rad)}px`,
						top: `${62 - r * Math.cos(rad)}px`,
						background: pure,
					}}
				/>
				<div
					class="sv"
					role="slider"
					aria-label={t("Saturation and brightness", "Насыщенность и яркость")}
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={Math.round(shown.s * 100)}
					aria-valuetext={color}
					tabIndex={-1}
					data-testid="color-sv"
					{...drag(pick)}
				>
					<DiskCanvas hue={shown.h} />
					<div
						class="sv-knob"
						style={{
							left: `${50 + knob.x * 50}%`,
							top: `${50 + knob.y * 50}%`,
							background: color,
						}}
					/>
				</div>
			</div>
		</div>
	);
}

const DISK_PX = 76;

/** Круг насыщенности и яркости для тона `hue`: рисуется по точкам, как в `diskToSv`. */
function DiskCanvas({ hue }: { hue: number }) {
	const ref = useRef<HTMLCanvasElement>(null);
	useLayoutEffect(() => {
		const canvas = ref.current;
		const ctx = canvas?.getContext("2d");
		if (!canvas || !ctx) return;
		const n = Math.round(DISK_PX * Math.min(2, window.devicePixelRatio || 1));
		canvas.width = n;
		canvas.height = n;
		const image = ctx.createImageData(n, n);
		const half = n / 2;
		for (let py = 0; py < n; py++) {
			const y = (py + 0.5 - half) / half;
			for (let px = 0; px < n; px++) {
				const x = (px + 0.5 - half) / half;
				const edge = 1 - Math.hypot(x, y);
				if (edge <= -1 / half) continue;
				const hex = hsvToHex({ h: hue, ...diskToSvRaw(x, y) });
				const at = (py * n + px) * 4;
				image.data[at] = Number.parseInt(hex.slice(1, 3), 16);
				image.data[at + 1] = Number.parseInt(hex.slice(3, 5), 16);
				image.data[at + 2] = Number.parseInt(hex.slice(5, 7), 16);
				// Сглаженный край круга.
				image.data[at + 3] = Math.round(
					255 * Math.min(1, (edge * half + 1) / 2),
				);
			}
		}
		ctx.putImageData(image, 0, 0);
	}, [hue]);
	return <canvas ref={ref} />;
}

const PLATE_LABELS = (): Record<PlateId, string> => ({
	none: t("None", "Нет"),
	outline: t("Outline", "Обводка"),
	dim: t("Dim", "Тень"),
	black: t("Black", "Чёрный"),
});

const FONT_IDS = Object.keys(FONTS) as FontId[];

/** Меню оформления по ПКМ (этап 27f): размер, шрифт и цвет реплики или перевода, сброс. */
export function StyleMenu({
	at,
	look,
	onClose,
}: {
	at: MenuAt;
	look: SubtitleStyleControl;
	onClose(): void;
}) {
	const ref = useRef<HTMLDivElement>(null);
	const [block, setBlock] = useState<Block>(at.block);
	const [fontsOpen, setFontsOpen] = useState(false);
	const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
	const style: SubtitleStyle = look.style.value;
	const text = style[block];
	const patch = (next: Partial<SubtitleStyle["cue"]>) =>
		look.set({ ...style, [block]: { ...text, ...next } });

	// Меню целиком в плеере: у правого и нижнего края — сдвигаем внутрь.
	useLayoutEffect(() => {
		const el = ref.current;
		const root = el?.getRootNode();
		const host = root instanceof ShadowRoot ? root.host : null;
		if (!el || !host) return;
		const w = host.clientWidth;
		const h = host.clientHeight;
		setPos({
			left:
				at.side === "right" ? Math.max(EDGE, w - el.offsetWidth - EDGE) : EDGE,
			top: Math.max(EDGE, (h - el.offsetHeight) / 2),
		});
	}, [at.side]);

	// Клик мимо меню и Esc — закрыть.
	const close = useRef(onClose);
	close.current = onClose;
	useLayoutEffect(() => {
		const el = ref.current;
		if (el) isolate(el);
		const outside = (e: Event) => {
			if (el && !e.composedPath().includes(el)) close.current();
		};
		const esc = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			e.stopPropagation();
			e.preventDefault();
			close.current();
		};
		window.addEventListener("pointerdown", outside, true);
		window.addEventListener("keydown", esc, true);
		return () => {
			window.removeEventListener("pointerdown", outside, true);
			window.removeEventListener("keydown", esc, true);
		};
	}, []);

	const size = (text.size - SIZE_MIN) / (SIZE_MAX - SIZE_MIN);
	const placed = Boolean(style.place || style.box);
	const setBox = (patch: CueBox) => {
		const { box: _old, ...rest } = style;
		const box = clampBox({ ...style.box, ...patch });
		look.set(box ? { ...rest, box } : rest);
	};
	return (
		<div
			ref={ref}
			class="menu"
			role="dialog"
			aria-label={t("Subtitle style", "Оформление субтитров")}
			data-testid="style-menu"
			data-side={at.side}
			style={
				pos
					? { left: `${pos.left}px`, top: `${pos.top}px` }
					: { visibility: "hidden" }
			}
			onContextMenu={(e) => {
				e.preventDefault();
				e.stopPropagation();
			}}
			onPointerDown={(e) => {
				if (!(e.target as HTMLElement).closest(".popup")) setFontsOpen(false);
			}}
		>
			<div class="title">{t("Subtitles", "Субтитры")}</div>
			<div class="seg" role="tablist">
				{(["cue", "ru"] as const).map((id) => (
					<button
						key={id}
						type="button"
						role="tab"
						aria-selected={block === id}
						data-testid={`style-tab-${id}`}
						onClick={() => setBlock(id)}
					>
						{id === "cue"
							? t("Original", "Оригинал")
							: t("Translation", "Перевод")}
					</button>
				))}
			</div>
			<div class="group">
				<div class="row">
					<span>{t("Size", "Размер")}</span>
					<div class="ctl">
						<Slider
							label={t("Size", "Размер")}
							testId="style-size"
							value={size}
							onChange={(v) =>
								patch({
									size: Math.round(SIZE_MIN + v * (SIZE_MAX - SIZE_MIN)),
								})
							}
						/>
						<span class="num" data-testid="style-size-value">
							{text.size}
						</span>
					</div>
				</div>
				<div class="row">
					<span>{t("Font", "Шрифт")}</span>
					<div class="popup">
						<button
							type="button"
							data-testid="style-font"
							aria-haspopup="listbox"
							aria-expanded={fontsOpen}
							style={{ fontFamily: FONTS[text.font].family }}
							onClick={() => setFontsOpen(!fontsOpen)}
						>
							{FONTS[text.font].label}
							<Chevrons />
						</button>
						{fontsOpen && (
							<div class="list" role="listbox">
								{FONT_IDS.map((id) => (
									<button
										key={id}
										type="button"
										role="option"
										aria-selected={text.font === id}
										data-testid={`style-font-${id}`}
										style={{ fontFamily: FONTS[id].family }}
										onClick={() => {
											patch({ font: id });
											setFontsOpen(false);
										}}
									>
										<span class="tick">{text.font === id ? "✓" : ""}</span>
										{FONTS[id].label}
									</button>
								))}
							</div>
						)}
					</div>
				</div>
				<div class="row">
					<span>{t("Color", "Цвет")}</span>
					<span class="swatch-dot" style={{ background: text.color }} />
				</div>
				<ColorWheel
					key={block}
					color={text.color}
					onChange={(color) => patch({ color })}
				/>
				<div class="row">
					<span>{t("Background", "Фон")}</span>
					<div class="seg">
						{PLATES.map((id) => (
							<button
								key={id}
								type="button"
								aria-pressed={style.plate === id}
								data-testid={`style-plate-${id}`}
								onClick={() => look.set({ ...style, plate: id })}
							>
								{PLATE_LABELS()[id]}
							</button>
						))}
					</div>
				</div>
			</div>
			{/* Размер плашки (27j) — общий для реплики и перевода: тянуть можно и за края. */}
			<div class="group">
				<div class="row">
					<span>{t("Width", "Ширина")}</span>
					<div class="ctl">
						<Slider
							label={t("Width", "Ширина")}
							testId="style-width"
							value={
								((style.box?.w ?? DEFAULT_WIDTH) - BOX_W_MIN) /
								(BOX_W_MAX - BOX_W_MIN)
							}
							onChange={(v) =>
								setBox({ w: BOX_W_MIN + v * (BOX_W_MAX - BOX_W_MIN) })
							}
						/>
						<span class="num" data-testid="style-width-value">
							{style.box?.w === undefined
								? t("Auto", "Авто")
								: `${Math.round(style.box.w * 100)}%`}
						</span>
					</div>
				</div>
				<div class="row">
					<span>{t("Height", "Высота")}</span>
					<div class="ctl">
						<Slider
							label={t("Height", "Высота")}
							testId="style-height"
							value={(style.box?.h ?? 0) / BOX_H_MAX}
							onChange={(v) => setBox({ h: v * BOX_H_MAX })}
						/>
						<span class="num" data-testid="style-height-value">
							{style.box?.h === undefined
								? t("Auto", "Авто")
								: `${Math.round(style.box.h * 100)}%`}
						</span>
					</div>
				</div>
			</div>
			<div class="foot">
				<button
					type="button"
					class="btn"
					data-testid="style-reset"
					onClick={() =>
						look.set({
							...style,
							[block]: DEFAULT_STYLE[block],
							plate: DEFAULT_STYLE.plate,
						})
					}
				>
					{t("Reset", "Сбросить")}
				</button>
				{placed && (
					<button
						type="button"
						class="btn"
						data-testid="style-reset-place"
						onClick={() => {
							look.set(withoutLayout(style));
						}}
					>
						{t("Reset Position", "Вернуть на место")}
					</button>
				)}
				<span class="spacer" />
				<button
					type="button"
					class="btn primary"
					data-testid="style-close"
					onClick={onClose}
				>
					{t("Done", "Готово")}
				</button>
			</div>
		</div>
	);
}

/** Стрелки ⌃⌄ всплывающей кнопки macOS. */
function Chevrons() {
	return (
		<svg class="chev" viewBox="0 0 9 13" aria-hidden="true">
			<path
				d="M1.5 4.5 4.5 1.5 7.5 4.5M1.5 8.5 4.5 11.5 7.5 8.5"
				fill="none"
				stroke="currentColor"
				stroke-width="1.5"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
		</svg>
	);
}
