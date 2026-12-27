// Ширина плашки (этап 36, DECISIONS п. 309). CSS умеет «по тексту, но не шире половины плеера», а
// «не выше двух строк» — нет: сколько строк вышло, известно только после вёрстки. Поэтому ширину
// подбираем замером, до отрисовки кадра.

/** Выше стольких строк реплика и перевод не бывают, пока плашке есть куда расшириться. */
export const MAX_LINES = 2;
// Точность подбора, px: лишние поля в пару пикселей глазу не видны.
const STEP_PX = 2;

/** Ширина плашки: `base` — как в стилях, `most` — самая большая, число — px. */
export type PlateWidth = "base" | "most" | number;

export interface Plate {
	/** Ставит ширину и считает строки у каждого текста плашки: реплики и перевода. */
	rows(width: PlateWidth): number[];
	/** Ширина плашки сейчас, px. */
	width(): number;
}

const total = (rows: readonly number[]) => rows.reduce((sum, n) => sum + n, 0);

/**
 * Какой ширины быть плашке. Больше двух строк — самая узкая, при которой их две (или сколько
 * выйдет у самой широкой). Две — самая узкая с тем же числом строк: строки ровные, фон по тексту.
 * `own` — ширину задал пользователь: у́же неё плашка не бывает.
 */
export function fitWidth(plate: Plate, own: boolean): PlateWidth {
	const rows = plate.rows("base");
	// Ширину по стилям числом не повторяем: округление на долю пикселя перенесло бы слово.
	let fit: PlateWidth = "base";
	let limit = rows;
	let low = 0;
	let high = plate.width();
	if (rows.some((n) => n > MAX_LINES)) {
		const most = plate.rows("most");
		if (total(most) < total(rows)) {
			limit = rows.map((n, i) =>
				Math.min(n, Math.max(most[i] ?? 0, MAX_LINES)),
			);
			fit = "most";
			low = high;
			high = plate.width();
		}
	}
	// Расширяться незачем: своя ширина остаётся, а одна строка и так по тексту.
	if (fit === "base" && (own || limit.every((n) => n <= 1))) return fit;
	while (high - low > STEP_PX) {
		const middle = Math.round((low + high) / 2);
		if (plate.rows(middle).every((n, i) => n <= (limit[i] ?? 0))) {
			fit = middle;
			high = middle;
		} else low = middle;
	}
	return fit;
}

// Строки считаем по высоте: у полосы готовности перевода она чуть больше строки — округляется.
// Размеры — `offset*`: масштаб плеера (`transform` чужого сайта) их не меняет.
function rowsIn(el: HTMLElement): number {
	const line = Number.parseFloat(getComputedStyle(el).lineHeight);
	return Math.round(el.offsetHeight / line) || 0;
}

/** Подбирает ширину плашке на странице. Скрытую не трогает: у неё нет размеров. */
export function fitCue(cue: HTMLElement): void {
	const texts = [...cue.querySelectorAll<HTMLElement>(".lines, .ru")];
	const plate: Plate = {
		rows(width) {
			if (width === "base") delete cue.dataset.fit;
			else cue.dataset.fit = width === "most" ? "most" : "set";
			if (typeof width === "number")
				cue.style.setProperty("--fit", `${width}px`);
			return texts.map(rowsIn);
		},
		width: () => cue.offsetWidth,
	};
	if (!plate.width()) return;
	plate.rows(fitWidth(plate, cue.hasAttribute("data-wide")));
}
