import type { PlayerChrome } from "../../../core/ports";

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
	const pad = (24 - size) / 2;
	svg.setAttribute("viewBox", `${pad} ${pad} ${size} ${size}`);
	svg.setAttribute("width", like.getAttribute("width") ?? "24");
	svg.setAttribute("height", like.getAttribute("height") ?? "24");
}

/** Кнопка Words EX — в правой части панели плеера, перед кнопкой субтитров (F2). */
export function createYoutubeChrome(player: HTMLElement): PlayerChrome {
	return {
		placeButton(button) {
			button.classList.add("ytp-button");
			const place = () => {
				if (player.contains(button)) return;
				const right = player.querySelector(".ytp-right-controls");
				if (!right) return;
				fitIcon(button, right);
				const anchor = right.querySelector(".ytp-subtitles-button");
				if (anchor?.parentElement)
					anchor.parentElement.insertBefore(button, anchor);
				else right.prepend(button);
			};
			place();
			// YouTube перерисовывает панель (смена видео, мини-плеер) — возвращаем кнопку.
			new MutationObserver(place).observe(player, {
				childList: true,
				subtree: true,
			});
		},
	};
}
