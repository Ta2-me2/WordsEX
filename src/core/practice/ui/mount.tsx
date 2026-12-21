import { computed, effect } from "@preact/signals";
import { render } from "preact";
import { followUiLang } from "../../i18n";
import type { SceneContext } from "../../session";
import { createTalk } from "../talk";
import { createPanelControl, Panel, type PracticePanelDeps } from "./Panel";
import { STYLE } from "./style";

export interface PracticePanel {
	host: HTMLElement;
	focus(): void;
	/** Esc: закрыть меню, мини-чат попапа или чат фразы; нечего — `false`. */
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
	// Направление письма — по языку интерфейса (30b); строки клипа — по его языку.
	const unDir = followUiLang(root);

	const page = document.documentElement;
	const paint = () => {
		host.dataset.theme = page.hasAttribute("dark") ? "dark" : "light";
	};
	paint();
	const themes = new MutationObserver(paint);
	themes.observe(page, { attributes: true, attributeFilter: ["dark"] });
	const { popup, runner, subtitles } = deps;
	// Реплики замерли вместе с фразами: соседи объяснения — из них.
	const context = computed((): SceneContext | null => {
		const deck = runner.deck.value;
		const now = subtitles.peek();
		return deck && now.kind === "track"
			? {
					videoKey: now.videoKey,
					trackKey: now.trackKey,
					cues: [...new Set(deck.phrases.map(({ cue }) => cue))],
				}
			: null;
	});
	const talk = createTalk({
		runner,
		context,
		...(deps.ai && { ai: deps.ai }),
	});
	const control = createPanelControl(deps, root, talk);
	root.addEventListener("keydown", control.onKey);
	root.addEventListener("mousedown", control.onMouseDown);
	const stopPopup = effect(() => {
		// Именно `stage`: в рекламе попапа нет.
		const { stage } = runner.game.value;
		const phrase =
			stage.kind === "marked"
				? runner.deck.value?.phrases[stage.turn.index]
				: undefined;
		if (phrase) popup?.show(phrase.cue, context.value);
		else popup?.hide();
	});
	render(<Panel control={control} />, root);
	document.body.append(host);

	return {
		host,
		focus: control.focus,
		escape() {
			const open = control.menu.peek();
			control.menu.value = false;
			if (open) return true;
			if (popup?.holding.peek()) {
				popup.on.closeChat();
				// Пока чат держал попап, мышь могла уйти.
				if (!shadow.querySelector(".pop:hover")) popup.hover.leave();
				control.focus();
				return true;
			}
			if (!talk.chat.peek()?.open) return false;
			talk.on.closeChat();
			control.focus();
			return true;
		},
		focusBox: (box) => void control.boxes.focus(box, "end"),
		destroy() {
			themes.disconnect();
			stopPopup();
			talk.destroy();
			popup?.hide();
			render(null, root);
			unDir();
			host.remove();
		},
	};
}
