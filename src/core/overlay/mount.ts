import { signal } from "@preact/signals";
import { h, render } from "preact";
import type { Cue } from "../cues";
import { followFullscreen } from "./fullscreen";
import { Overlay } from "./Overlay";

const STYLE = `
:host { position: absolute; inset: 0; pointer-events: none; z-index: 60; }
.cue {
	position: absolute; left: 50%; bottom: 8%; transform: translateX(-50%);
	max-width: 80%; padding: 0.2em 0.6em; border-radius: 4px;
	background: rgba(8, 8, 8, 0.75); color: #fff; text-align: center;
	font: 500 28px/1.3 system-ui, sans-serif; white-space: pre-wrap;
}`;

export interface OverlayOptions {
	/** CSS, прячущий родные субтитры сайта, пока расширение включено. */
	nativeCss: string;
}

export function mountOverlay(initial: HTMLElement, options: OverlayOptions) {
	let container = initial;
	const shown = signal<Cue | null>(null);
	const host = document.createElement("div");
	host.id = "words-ex-overlay";
	const root = host.attachShadow({ mode: "open" });
	const style = document.createElement("style");
	style.textContent = STYLE;
	const mountPoint = document.createElement("div");
	root.append(style, mountPoint);
	container.append(host);
	render(h(Overlay, { shown }), mountPoint);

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
			shown.value = cue;
			host.dataset.state = "shown";
		},
		hide() {
			shown.value = null;
			host.dataset.state = "hidden";
		},
		// Выключено (F2) — родные субтитры сайта на месте.
		setNative(visible: boolean) {
			if (visible) hideNative.remove();
			else if (!hideNative.isConnected) document.head.append(hideNative);
		},
	};
}
