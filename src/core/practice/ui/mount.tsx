import { render } from "preact";
import { createPanelControl, Panel, type PracticePanelDeps } from "./Panel";
import { STYLE } from "./style";

export interface PracticePanel {
	host: HTMLElement;
	focus(): void;
	/** Esc: закрыть меню; нечего — `false`. */
	escape(): boolean;
	focusBox(box: number): void;
	destroy(): void;
}

/** Панель в Shadow DOM; место на странице ей задаёт платформа. */
export function mountPracticePanel(deps: PracticePanelDeps): PracticePanel {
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
	const control = createPanelControl(deps, root);
	root.addEventListener("keydown", control.onKey);
	root.addEventListener("mousedown", control.onMouseDown);
	render(<Panel control={control} />, root);
	document.body.append(host);

	return {
		host,
		focus: control.focus,
		escape() {
			const open = control.menu.peek();
			control.menu.value = false;
			return open;
		},
		focusBox: (box) => void control.boxes.focus(box, "end"),
		destroy() {
			themes.disconnect();
			render(null, root);
			host.remove();
		},
	};
}
