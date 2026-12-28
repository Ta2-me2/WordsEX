// Призрачный курсор (этап 37): показывает жест, пока мышь человека стоит. Просили меньше
// движения — не показываем.

const FLY = "cubic-bezier(.45,0,.2,1)";
type Point = readonly [number, number];

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

const centreOf = (el: Element): Point => {
	const box = el.getBoundingClientRect();
	return [box.left + box.width / 2, box.top + box.height / 2];
};

export interface Ghost {
	click(el: Element | null, right?: boolean): Promise<void>;
	hover(el: Element | null): Promise<void>;
	/** Протянуть от первого элемента до последнего, подсвечивая пройденные. */
	across(els: readonly Element[]): Promise<void>;
	haul(
		el: Element | null,
		dx: number,
		dy: number,
		plate: Element | null,
	): Promise<void>;
}

export function createGhost(node: HTMLElement) {
	const lit = new Set<Element>();
	const mark = (el: Element) => {
		el.setAttribute("data-demo", "");
		lit.add(el);
	};
	const clear = () => {
		for (const el of lit) el.removeAttribute("data-demo");
		lit.clear();
		delete node.dataset.press;
	};
	const fly = (from: Point, to: Point, ms: number, fade: [number, number]) =>
		node.animate(
			[
				{ transform: `translate(${from[0]}px,${from[1]}px)`, opacity: fade[0] },
				{ transform: `translate(${to[0]}px,${to[1]}px)`, opacity: fade[1] },
			],
			{ duration: ms, easing: FLY, fill: "forwards" },
		).finished;
	const come = (p: Point) => fly([p[0] - 90, p[1] + 70], p, 650, [0, 1]);
	const leave = (p: Point) => fly(p, [p[0] + 14, p[1] + 14], 260, [1, 0]);
	const press = (right = false) => {
		node.dataset.press = right ? "right" : "left";
	};
	const release = () => {
		delete node.dataset.press;
	};
	const ghost: Ghost = {
		async click(el, right) {
			if (!el) return;
			const p = centreOf(el);
			await come(p);
			press(right);
			await wait(230);
			release();
			await wait(420);
			await leave(p);
		},
		async hover(el) {
			if (!el) return;
			const p = centreOf(el);
			await come(p);
			mark(el);
			await wait(900);
			clear();
			await leave(p);
		},
		async across(els) {
			const [first, last] = [els[0], els.at(-1)];
			if (!first || !last) return;
			const [p, q] = [centreOf(first), centreOf(last)];
			await come(p);
			press();
			mark(first);
			await wait(260);
			const flying = fly(p, q, 900, [1, 1]);
			await wait(500);
			for (const el of els) mark(el);
			await flying;
			await wait(350);
			release();
			await wait(350);
			clear();
			await leave(q);
		},
		async haul(el, dx, dy, plate) {
			if (!el) return;
			const p = centreOf(el);
			const q: Point = [p[0] + dx, p[1] + dy];
			await come(p);
			press();
			if (plate) mark(plate);
			await wait(260);
			await fly(p, q, 800, [1, 1]);
			await wait(250);
			clear();
			await leave(q);
		},
	};

	let run = 0;
	let movedAt = 0;
	window.addEventListener(
		"pointermove",
		(e) => {
			if (e.isTrusted) movedAt = performance.now();
		},
		{ capture: true, passive: true },
	);
	const stop = () => {
		run++;
		for (const animation of node.getAnimations()) animation.cancel();
		clear();
	};
	return {
		stop,
		/** Повторять показ, пока не остановят. Человек двигает мышь или жмёт — не мешаем. */
		async play(demo: (ghost: Ghost) => Promise<void>) {
			stop();
			if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
			const token = run;
			await wait(700);
			while (token === run) {
				if (performance.now() - movedAt > 1400)
					// Показ прервали — анимация отменяется исключением, это не ошибка.
					await demo(ghost).catch(() => {});
				await wait(1100);
			}
		},
	};
}
