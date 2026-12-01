import { batch, computed, signal } from "@preact/signals";
import { useLayoutEffect, useRef } from "preact/hooks";
import type { Cue } from "../../cues";
import {
	createPopup,
	NO_IDIOMS,
	type PopupStage,
	type PopupWords,
} from "../../overlay/popup";
import { WordPopup } from "../../overlay/WordPopup";
import type { SceneContext } from "../../session";
import { lineTranslation, type PracticeTranslation } from "../line";

// Попап слов проверенной фразы (F16): тот же, что в субтитрах.

const MARGIN = 8;

/** Сдвиг попапа у края окна: `x` — середина слова, `half` — полширины попапа. */
export const popupShift = (x: number, half: number, width: number): number =>
	Math.max(MARGIN + half - x, Math.min(0, width - MARGIN - half - x));

const STAGE: PopupStage = {
	row: (el) => el.closest(".words"),
	frame: () => null,
	pop: (el) => el.closest(".words")?.querySelector(".pop") ?? null,
	below: () => false,
};

export type PracticePopup = Pick<
	ReturnType<typeof createPopup>,
	"view" | "hover" | "on" | "lit" | "holding"
> & {
	/** Реплика проверенной фразы. */
	show(cue: Cue, context: SceneContext | null): void;
	hide(): void;
};

export function createPracticePopup(
	words: PopupWords,
	translation: Pick<PracticeTranslation, "translations">,
): PracticePopup {
	const shown = signal<Cue | null>(null);
	const context = signal<SceneContext | null>(null);
	const idioms = computed(() => {
		const cue = shown.value;
		const found =
			cue && lineTranslation(cue.id, translation.translations.value);
		return found?.idioms ?? NO_IDIOMS;
	});
	const { view, hover, on, lit, holding } = createPopup(
		shown,
		context,
		words,
		idioms,
		(id) => lineTranslation(id, translation.translations.peek())?.ru,
		STAGE,
	);
	const put = (cue: Cue | null, next: SceneContext | null) =>
		batch(() => {
			context.value = next;
			shown.value = cue;
		});
	return {
		view,
		hover,
		on,
		lit,
		holding,
		show: put,
		hide() {
			hover.cancel();
			on.closeChat();
			put(null, null);
		},
	};
}

/** Попап над словом; у края окна сдвинут внутрь, а хвостик остаётся на слове. */
export function PopupAt({ popup }: { popup: PracticePopup }) {
	const ref = useRef<HTMLDivElement>(null);
	const view = popup.view.value;
	const left = view?.left;
	const word = view?.card.word;
	useLayoutEffect(() => {
		const pop = ref.current?.querySelector<HTMLElement>(".pop");
		if (!pop || left === undefined || word === undefined) return;
		const place = () => {
			const shift = popupShift(left, pop.offsetWidth / 2, innerWidth);
			pop.style.setProperty("--shift", `${shift}px`);
		};
		place();
		// Объяснение растёт потоком.
		const sizes = new ResizeObserver(place);
		sizes.observe(pop);
		return () => sizes.disconnect();
	}, [left, word]);
	return (
		<div ref={ref} class="popup">
			<WordPopup view={popup.view} on={popup.on} />
		</div>
	);
}
