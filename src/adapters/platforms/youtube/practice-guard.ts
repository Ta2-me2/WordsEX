const KEYS = ["keydown", "keypress", "keyup"] as const;
const MOUSE = [
	"pointerdown",
	"pointerup",
	"mousedown",
	"mouseup",
	"click",
	"dblclick",
	"contextmenu",
	"touchstart",
	"touchend",
] as const;

const swallow = (event: Event) => {
	event.preventDefault();
	event.stopImmediatePropagation();
};

// Клавиша закрыла игру по `keydown`: её отпускание сайту тоже ни к чему.
function swallowKeyUp(key: string) {
	const onUp = (event: KeyboardEvent) => {
		if (event.key !== key) return;
		window.removeEventListener("keyup", onUp, true);
		swallow(event);
	};
	window.addEventListener("keyup", onUp, true);
}

/**
 * Клавиши и мышь игры не доходят до сайта (Д0, DECISIONS п. 250): в панели их гасит её host на
 * всплытии, чтобы поля получили своё, а при фокусе вне панели и над видео — `window` в capture.
 */
export function createPracticeGuard(deps: {
	host: HTMLElement;
	layer: HTMLElement;
	/** В рекламе слой пропускает мышь: работает «Skip ad». */
	isAd(): boolean;
	onEscape(): void;
	focus(): void;
}): { destroy(): void } {
	const { host, layer } = deps;
	const off = new AbortController();
	const { signal } = off;

	// Return в итогах закрывает игру посреди нажатия.
	let enterHeld = false;

	const onKey = (event: KeyboardEvent) => {
		if (event.isComposing) return;
		// Сочетания и F5, F12 — браузеру.
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		if (/^F\d+$/.test(event.key)) return;
		if (event.key === "Escape") {
			swallow(event);
			if (event.type !== "keydown" || event.repeat) return;
			swallowKeyUp("Escape");
			deps.onEscape();
			return;
		}
		if (event.key === "Enter") enterHeld = event.type !== "keyup";
		if (event.composedPath().includes(host)) return;
		swallow(event);
		if (event.type === "keydown") deps.focus();
	};
	const onMouse = (event: Event) => {
		if (event.composedPath().includes(layer) && !deps.isAd()) swallow(event);
	};
	const stop = (event: Event) => event.stopPropagation();

	for (const type of KEYS) {
		window.addEventListener(type, onKey, { capture: true, signal });
		host.addEventListener(type, stop, { signal });
	}
	for (const type of MOUSE) {
		window.addEventListener(type, onMouse, {
			capture: true,
			passive: false,
			signal,
		});
		host.addEventListener(type, stop, { signal });
	}
	// Запасной путь: двойной клик по видео во время рекламы.
	document.addEventListener(
		"fullscreenchange",
		() => {
			if (document.fullscreenElement)
				document.exitFullscreen().catch(() => undefined);
		},
		{ signal },
	);
	return {
		destroy() {
			off.abort();
			if (enterHeld) swallowKeyUp("Enter");
		},
	};
}
