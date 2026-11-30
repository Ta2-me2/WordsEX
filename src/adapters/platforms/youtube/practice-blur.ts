import { effect, type ReadonlySignal, signal } from "@preact/signals";
import { clampBlur } from "../../../core/practice/settings";

/**
 * Полоса размытия над текстом в кадре (F16). Создавать до `createPracticeGuard`: он гасит
 * события слоя на `window`, и слушатели края должны стоять раньше.
 */
export function createPracticeBlur(deps: {
	container: HTMLElement;
	layer: HTMLElement;
	on: ReadonlySignal<boolean>;
	/** Ответ ещё не проверен. */
	hiding: ReadonlySignal<boolean>;
	/** Доля высоты кадра. */
	height: ReadonlySignal<number>;
	/** Край отпустили. */
	setHeight(value: number): void;
	isAd(): boolean;
}): { destroy(): void } {
	const { container, layer, on, hiding, height } = deps;
	const strip = document.createElement("div");
	strip.id = "words-ex-practice-blur";
	const grip = document.createElement("div");
	grip.id = "words-ex-practice-blur-grip";
	strip.append(grip);
	layer.append(strip);
	const video = container.querySelector("video");
	// Высота, пока край тянут.
	const dragged = signal<number | null>(null);

	// По кадру, а не по плееру: в узком окне у видео чёрные поля.
	const frame = () => {
		const base = layer.getBoundingClientRect();
		const rect = video?.getBoundingClientRect();
		if (!rect?.width || !rect.height) return base;
		// Пока видео не загрузилось, YouTube держит его над плеером (живая проверка 30.11.2026).
		const inside = rect.bottom > base.top && rect.top < base.bottom;
		return inside ? rect : base;
	};
	const place = () => {
		const rect = frame();
		const base = layer.getBoundingClientRect();
		const tall = rect.height * (dragged.peek() ?? height.peek());
		strip.style.left = `${rect.left - base.left}px`;
		strip.style.width = `${rect.width}px`;
		strip.style.height = `${tall}px`;
		strip.style.top = `${rect.bottom - base.top - tall}px`;
	};

	const off = new AbortController();
	const listen = (
		type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
		cb: (event: PointerEvent) => void,
	) => window.addEventListener(type, cb, { capture: true, signal: off.signal });
	const take = (event: Event) => {
		event.preventDefault();
		event.stopImmediatePropagation();
	};
	listen("pointerdown", (event) => {
		if (!event.composedPath().includes(grip)) return;
		if (event.button !== 0 || deps.isAd()) return;
		dragged.value = height.peek();
	});
	listen("pointermove", (event) => {
		if (dragged.peek() === null) return;
		take(event);
		const rect = frame();
		dragged.value = clampBlur((rect.bottom - event.clientY) / rect.height);
	});
	listen("pointerup", (event) => {
		const value = dragged.peek();
		if (value === null) return;
		take(event);
		deps.setHeight(value);
		dragged.value = null;
	});
	listen("pointercancel", (event) => {
		if (dragged.peek() === null) return;
		take(event);
		dragged.value = null;
	});

	const stopShow = effect(() => {
		const shown = on.value && hiding.value;
		strip.hidden = !shown;
		if (shown) place();
		else dragged.value = null;
	});
	const stopPlace = effect(() => {
		void height.value;
		void dragged.value;
		place();
	});
	const sizes = new ResizeObserver(place);
	sizes.observe(layer);
	// YouTube двигает видео и без смены размера: место — в его `style`.
	const moves = new MutationObserver(place);
	if (video) {
		sizes.observe(video);
		moves.observe(video, { attributes: true, attributeFilter: ["style"] });
	}
	window.addEventListener("resize", place, { signal: off.signal });

	return {
		destroy() {
			off.abort();
			stopShow();
			stopPlace();
			sizes.disconnect();
			moves.disconnect();
			strip.remove();
		},
	};
}
