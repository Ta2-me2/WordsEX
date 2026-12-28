import type { Turn } from "../navigation";
import { fly, type Takeoff, takeoff } from "./flight";

// Карусель прошлых фраз (этап 35): ↑ — фраза уезжает вправо, более ранняя приезжает слева;
// к более поздней — наоборот. Едет только сама фраза с переводом: строка под ней стоит на месте.
// Фраза, которая осталась на экране, не едет, а перелетает: ↓ — нижняя строка поднимается наверх,
// ↑ с неё — опускается обратно (просьба пользователя 28.12.2026).

const MOVE_MS = 400;
// Разгон и торможение: видно, откуда фраза едет, а не только куда приехала.
const EASE = "cubic-bezier(0.45, 0.05, 0.25, 1)";
// Перелёт и карусель делят место: сначала его освобождают, потом занимают — иначе строки налезают.
const FIRST_MS = 280;
const THEN = { delay: 90, duration: MOVE_MS - 90, fill: "backwards" } as const;
/** «Уменьшить движение» в системе: фразы меняются проявлением, без езды. */
const CALM_MS = 120;
/** Доли ширины плеера: просвет между фразами и самый длинный путь. */
const GAP = 0.04;
const FARTHEST = 0.62;

export function createSlide(root: ShadowRoot) {
	let turn: Turn | undefined;
	let old: HTMLElement | null = null;
	let flight: { start: Takeoff; rises: boolean } | null = null;
	let land: (() => void) | null = null;
	/** Перелёт закончить сразу: текст встаёт на своё место. */
	const settle = () => {
		land?.();
		land = null;
	};
	return {
		settle,
		/**
		 * До смены фразы: прежняя остаётся на экране слепком, чтобы уехать. `asked` и `live` — какие
		 * фразы будут крупно и снизу: осталась на экране — запоминаем, откуда ей лететь.
		 */
		leave(next: Turn, asked: string, live?: string) {
			settle();
			turn = next;
			old?.remove();
			old = null;
			flight = null;
			const plate = root.querySelector<HTMLElement>(
				".cue[data-hint]:not([data-ghost])",
			);
			const card = plate?.querySelector<HTMLElement>(".card");
			if (!plate || !card) return;
			const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
			const lines = card.querySelector<HTMLElement>(".lines");
			const below = plate.querySelector<HTMLElement>(".live");
			if (!calm && below?.dataset.cue === asked)
				flight = { start: takeoff(below, below), rises: true };
			else if (!calm && lines && lines.dataset.cue === live) {
				// Вниз уходит она сама: слепок не нужен.
				flight = { start: takeoff(lines, card), rises: false };
				return;
			}
			// Нажали, пока фраза ещё ехала: уезжает с того места, где её застали.
			const { transform, opacity } = getComputedStyle(card);
			const ghost = plate.cloneNode(true) as HTMLElement;
			for (const el of ghost.querySelectorAll(".live, .pop, .edge"))
				el.remove();
			for (const el of [ghost, ...ghost.querySelectorAll("[data-testid]")])
				el.removeAttribute("data-testid");
			ghost.dataset.ghost = "";
			ghost.setAttribute("aria-hidden", "true");
			const moving = ghost.querySelector<HTMLElement>(".card");
			if (moving) Object.assign(moving.style, { transform, opacity });
			root.append(ghost);
			old = ghost;
		},
		/** Новая фраза уже на месте и своей ширины: обе проезжают один путь. */
		enter(plate: HTMLElement) {
			const card = plate.querySelector<HTMLElement>(".card");
			const ghost = old;
			const going = flight;
			flight = null;
			const side = turn === "forward" ? -1 : 1;
			const go = turn !== undefined;
			turn = undefined;
			old = null;
			if (!card || !go) return void ghost?.remove();
			const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
			const frame = root.host.getBoundingClientRect().width;
			const between =
				((ghost ?? plate).offsetWidth + plate.offsetWidth) / 2 + frame * GAP;
			const path = calm ? 0 : side * Math.min(between, frame * FARTHEST);
			const timing = { duration: calm ? CALM_MS : MOVE_MS, easing: EASE };
			for (const running of card.getAnimations()) running.cancel();
			card.dataset.moving = "";
			const text = plate.querySelector<HTMLElement>(
				going?.rises ? ".lines" : ".live",
			);
			const landing = going?.rises ? card : text;
			if (going && text && landing)
				land = fly(
					going.start,
					text,
					landing,
					plate,
					{ ...timing, ...(going.rises ? THEN : { duration: FIRST_MS }) },
					() => {
						land = null;
						if (going.rises) delete card.dataset.moving;
					},
				);
			// Поднялась снизу: перевода внизу не было — он проявляется под ней.
			if (land && going?.rises)
				card.querySelector(".ru")?.animate(
					[
						{ transform: "translateY(60%)", opacity: 0 },
						{ transform: "translateY(60%)", opacity: 0, offset: 0.5 },
						{ transform: "none", opacity: 1 },
					],
					{ ...timing, ...THEN },
				);
			else
				card.animate(
					[
						{ transform: `translateX(${-path}px)`, opacity: 0 },
						{ opacity: 0.8, offset: 0.5 },
						{ transform: "none", opacity: 1 },
					],
					{ ...timing, ...(land && THEN) },
				).onfinish = () => delete card.dataset.moving;
			const moving = ghost?.querySelector<HTMLElement>(".card");
			if (!ghost || !moving) return void ghost?.remove();
			const { transform, opacity } = moving.style;
			const away = moving.animate(
				[
					{ transform, opacity },
					{ opacity: Math.min(0.8, Number(opacity) || 0), offset: 0.4 },
					{ transform: `translateX(${path}px)`, opacity: 0 },
				],
				{
					...timing,
					...(land && { duration: FIRST_MS }),
					fill: "forwards",
				},
			);
			away.onfinish = () => ghost.remove();
		},
		/** Текст убрали: едущее не досматриваем. */
		clear() {
			settle();
			turn = undefined;
			old = null;
			flight = null;
			for (const el of root.querySelectorAll("[data-ghost]")) el.remove();
		},
	};
}
