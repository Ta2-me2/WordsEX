import { type ReadonlySignal, signal } from "@preact/signals";
import { loadUiLang, t, UI_LANG_KEY } from "../../../core/i18n";
import type { Mode } from "../../../core/navigation";
import { mountPowerButton } from "../../../core/overlay/power";
import type { PowerState } from "../../../core/power-state";
import { extensionSettings, onSettingsChange } from "../../settings";
import { createWebChrome } from "./chrome";
import { findPlayer } from "./players";

// Кнопка-предложение (Л8, DECISIONS п. 248): сайт не включён, но разведчик нашёл плеер. Только кнопка:
// ни источника, ни оверлея, ни клавиш. Нажатие включает сайт.

/** Заглушка состояния: всегда выключено, нажатие зовёт `onAccept`. */
export function offPower(onAccept: () => void): PowerState {
	const off: ReadonlySignal<boolean> = signal(false);
	return {
		enabled: off,
		temporary: off,
		mode: signal<Mode>("hear"),
		touched: signal(0),
		cycle: () => onAccept(),
		cycleVideo() {},
		offForVideo() {},
	};
}

export interface Offer {
	/** Главное видео сменилось: кнопка — за ним. */
	moveTo(video: HTMLVideoElement): void;
	destroy(): void;
}

/** Без опоры кнопка сбоку уехала бы из плеера; `undo` возвращает стиль страницы. */
function anchor(box: HTMLElement): () => void {
	if (getComputedStyle(box).position !== "static") return () => {};
	const before = box.style.position;
	box.style.position = "relative";
	return () => {
		box.style.position = before;
	};
}

let langLoaded = false;

export function startOffer(
	video: HTMLVideoElement,
	/** Включить сайт; `false` — не вышло. */
	onAccept: () => Promise<boolean>,
): Offer {
	if (!langLoaded) {
		langLoaded = true;
		loadUiLang(extensionSettings(), (cb) =>
			onSettingsChange([UI_LANG_KEY], cb),
		);
	}
	let found = findPlayer(video);
	let unanchor = anchor(found.root);
	let busy = false;
	let gone = false;
	const setBusy = (next: boolean) => {
		busy = next;
		// Не `disabled`: клик по такой кнопке достался бы плееру.
		controls.button.setAttribute("aria-disabled", String(next));
	};
	const controls = mountPowerButton(
		found.root,
		offPower(() => {
			if (busy) return;
			setBusy(true);
			void onAccept()
				.catch(() => false)
				.then((ok) => {
					if (ok || gone) return;
					setBusy(false);
					controls.notice(
						t(
							"Words EX: couldn’t turn on this site",
							"Words EX: не удалось включить сайт",
						),
					);
				});
		}),
		undefined,
		undefined,
		false,
		undefined,
		() => t("Turn on Words EX on this site", "Включить Words EX на этом сайте"),
	);
	const chrome = createWebChrome(found);
	chrome.placeButton(controls.button);
	return {
		moveTo(next) {
			const nextFound = findPlayer(next);
			if (nextFound.root === found.root) return;
			found = nextFound;
			unanchor();
			unanchor = anchor(found.root);
			controls.moveTo(found.root);
			chrome.moveTo(found);
		},
		destroy() {
			gone = true;
			chrome.destroy();
			controls.destroy();
			unanchor();
		},
	};
}
