import type { ReadonlySignal } from "@preact/signals";
import { render } from "preact";
import type { Subtitles } from "../../episode-status";
import { Panel } from "./Panel";

const STYLE = `
:host { --bg: #fff; --fg: #0f0f0f; --chip: rgba(0, 0, 0, 0.05); }
:host([data-theme="dark"]) { --bg: #0f0f0f; --fg: #f1f1f1; --chip: rgba(255, 255, 255, 0.1); }
.root {
	display: flex; flex-direction: column; height: 100%; box-sizing: border-box; overflow: auto;
	padding: 16px 24px; outline: none; color: var(--fg); background: var(--bg);
	font: 400 16px/1.4 Roboto, system-ui, sans-serif;
}
header { display: flex; align-items: center; gap: 16px; }
h1 {
	flex: 1; min-width: 0; margin: 0; font-size: 18px; font-weight: 500;
	overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
button {
	flex: none; height: 36px; padding: 0 16px; border: 0; border-radius: 18px; cursor: pointer;
	font: 500 14px Roboto, system-ui, sans-serif; color: inherit; background: var(--chip);
}
button:focus-visible { outline: 2px solid currentColor; }
p { margin: auto; }`;

export interface PracticePanel {
	host: HTMLElement;
	focus(): void;
	destroy(): void;
}

/** Панель в Shadow DOM; место на странице ей задаёт платформа. */
export function mountPracticePanel(deps: {
	title: string;
	subtitles: ReadonlySignal<Subtitles>;
	onStop(): void;
}): PracticePanel {
	const host = document.createElement("div");
	host.id = "words-ex-practice-panel";
	const shadow = host.attachShadow({ mode: "open" });
	const style = document.createElement("style");
	style.textContent = STYLE;
	const root = document.createElement("div");
	root.className = "root";
	root.tabIndex = -1;
	shadow.append(style, root);

	const page = document.documentElement;
	const paint = () => {
		host.dataset.theme = page.hasAttribute("dark") ? "dark" : "light";
	};
	paint();
	const themes = new MutationObserver(paint);
	themes.observe(page, { attributes: true, attributeFilter: ["dark"] });
	render(<Panel {...deps} />, root);
	document.body.append(host);

	return {
		host,
		// Не на «Stop»: Пробел закрыл бы игру.
		focus: () => root.focus({ preventScroll: true }),
		destroy() {
			themes.disconnect();
			render(null, root);
			host.remove();
		},
	};
}
