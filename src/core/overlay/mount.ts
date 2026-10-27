import { computed, type ReadonlySignal, signal } from "@preact/signals";
import { h, render } from "preact";
import type { Cue } from "../cues";
import type { Mode } from "../navigation";
import type { TranslationControl } from "../translate-runner";
import { type Display, translationView } from "../translation";
import { followFullscreen } from "./fullscreen";
import { Overlay } from "./Overlay";

const STYLE = `
:host { position: absolute; inset: 0; pointer-events: none; z-index: 60; }
.cue {
	position: absolute; left: 50%; bottom: 8%; transform: translateX(-50%);
	max-width: 80%; padding: 0.2em 0.6em; border-radius: 4px;
	background: rgba(8, 8, 8, 0.75); color: #fff; text-align: center;
	font: 500 28px/1.3 system-ui, sans-serif; white-space: pre-wrap;
}
/* Перевод под репликой (F2): размытый раскрывается наведением — ему нужны события мыши. */
.ru {
	margin-top: 0.2em; font-size: 0.8em; color: #ffe9a8; pointer-events: auto;
	transition: filter 0.15s;
}
.ru[data-look="blur"] { filter: blur(6px); }
.ru[data-look="blur"]:hover { filter: none; }
.ru[data-look="note"] { font-style: italic; color: #ccc; }
/* Значок запасного перевода: маленький и серый, размывается вместе с переводом.
   Подсказка своя и появляется по наведению на значок. */
.src { position: relative; display: inline-block; margin-left: 0.35em; color: #8a8a8a; }
.src svg { width: 0.75em; height: 0.75em; vertical-align: -0.05em; }
.src .tip {
	display: none; position: absolute; bottom: 140%; right: -0.5em; width: max-content;
	max-width: 22em; padding: 0.4em 0.6em; border-radius: 4px; background: rgba(8, 8, 8, 0.92);
	color: #ddd; font: 400 15px/1.35 system-ui, sans-serif; text-align: left; white-space: normal;
}
.src:hover .tip { display: block; }`;

export interface OverlayOptions {
	/** CSS, прячущий родные субтитры сайта, пока расширение включено. */
	nativeCss: string;
	/** Перевод под репликой (F2, F3): переводы дорожки, режим и способ показа. */
	translation?: {
		control: Pick<TranslationControl, "translations" | "status">;
		mode: ReadonlySignal<Mode>;
		display: ReadonlySignal<Display>;
	};
}

export function mountOverlay(initial: HTMLElement, options: OverlayOptions) {
	let container = initial;
	const shown = signal<Cue | null>(null);
	// Перевод раскрыт ↑. Новая фраза приходит со скрытым, повтор той же (↓) — нет.
	const reveal = signal(false);
	const t = options.translation;
	const translation = computed(() => {
		const cue = shown.value;
		if (!cue || !t) return null;
		const translated = t.control.translations.value.get(cue.id);
		const status = t.control.status.value;
		return translationView({
			mode: t.mode.value,
			display: t.display.value,
			reveal: reveal.value,
			ru: translated?.ru,
			pack: status.kind,
			fallback: translated?.fallback,
			vendor: "vendor" in status ? status.vendor : undefined,
			cloud: status.kind === "ready" ? status.name : undefined,
		});
	});
	const host = document.createElement("div");
	host.id = "words-ex-overlay";
	const root = host.attachShadow({ mode: "open" });
	const style = document.createElement("style");
	style.textContent = STYLE;
	const mountPoint = document.createElement("div");
	root.append(style, mountPoint);
	container.append(host);
	render(h(Overlay, { shown, translation }), mountPoint);

	const hideNative = document.createElement("style");
	hideNative.textContent = options.nativeCss;

	followFullscreen(host, () => container);

	return {
		/** Сайт заменил контейнер плеера: оверлей переезжает в новый. */
		moveTo(next: HTMLElement) {
			container = next;
			if (!document.fullscreenElement?.contains(host)) next.append(host);
		},
		show(cue: Cue) {
			if (shown.peek()?.id !== cue.id) reveal.value = false;
			shown.value = cue;
			host.dataset.state = "shown";
		},
		hide() {
			reveal.value = false;
			shown.value = null;
			host.dataset.state = "hidden";
		},
		toggleReveal() {
			if (shown.peek()) reveal.value = !reveal.peek();
		},
		// Выключено (F2) — родные субтитры сайта на месте.
		setNative(visible: boolean) {
			if (visible) hideNative.remove();
			else if (!hideNative.isConnected) document.head.append(hideNative);
		},
	};
}
