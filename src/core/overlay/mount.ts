import { signal } from "@preact/signals";
import { h, render } from "preact";
import type { Cue } from "../cues";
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
	/** CSS, прячущий родные субтитры сайта, пока расширение активно. */
	nativeCss: string;
}

export function mountOverlay(container: HTMLElement, options: OverlayOptions) {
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
	document.head.append(hideNative);

	// Полноэкранный режим (F2): показывается только содержимое fullscreenElement,
	// поэтому оверлей переезжает в него и возвращается в плеер при выходе.
	document.addEventListener("fullscreenchange", () => {
		const full = document.fullscreenElement;
		if (!full) {
			if (host.parentElement !== container) container.append(host);
		} else if (!full.contains(host)) {
			// В <video> дети не рисуются: берём контейнер плеера.
			(full instanceof HTMLVideoElement ? container : full).append(host);
		}
	});

	return {
		show(cue: Cue) {
			shown.value = cue;
			host.dataset.state = "shown";
		},
		hide() {
			shown.value = null;
			host.dataset.state = "hidden";
		},
	};
}
