import { useLayoutEffect, useRef } from "preact/hooks";
import { t } from "../../i18n";
import type { Turn } from "../game";
import { drawHint, type Hint, wordsOf } from "../marking";
import type { PracticeRunner } from "../runner";
import type { Boxes } from "./boxes";
import { MuteWord } from "./MuteWord";

/** Знак полной ширины: иероглиф, кана, хангыль, знаки CJK (Я9c) — вдвое шире латинской буквы. */
const WIDE =
	/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60ー]/u;

export const boxWidth = (word: string): number =>
	Math.min(
		260,
		Math.max(
			62,
			Array.from(word).reduce((sum, ch) => sum + (WIDE.test(ch) ? 26 : 16), 26),
		),
	);

/** Клетка одного слова. Само слово в DOM не попадает: только подсказка. */
export function WordBox({
	index,
	word,
	turn,
	hint,
	boxes,
	runner,
}: {
	index: number;
	word: string;
	turn: Turn;
	hint: Hint;
	boxes: Boxes;
	runner: PracticeRunner;
}) {
	const ref = useRef<HTMLTextAreaElement>(null);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		// Атрибутом: свойство `autocorrect` булево, и «off» включило бы его.
		el.setAttribute("autocorrect", "off");
		return boxes.register(index, el);
	}, [boxes, index]);

	const onInput = (event: Event) => {
		const el = event.currentTarget as HTMLTextAreaElement;
		const last = turn.asked.at(-1) === index;
		const composing = event instanceof InputEvent && event.isComposing;
		if (composing || last || !/\s/.test(el.value)) {
			runner.setBox(index, el.value.replace(/[\r\n\t]+/g, " "));
			return;
		}
		spread(el);
	};

	/** Слова из клетки — по клеткам: первое остаётся здесь. */
	const spread = (el: HTMLTextAreaElement, stay = false) => {
		const words = wordsOf(el.value);
		el.value = words[0] ?? "";
		if (words.length) runner.fill(index, words, stay);
		else runner.setBox(index, "");
	};

	// Набор через IME (Я9c): японскую или китайскую фразу пишут без пробелов, одним набором или
	// кусками. Когда кусок набран и в клетке несколько слов, раскладываем их, как по пробелу, но
	// фокус оставляем на последнем: кусок мог кончиться посреди слова (`勉強し` + `ています`).
	const onCompositionEnd = (event: CompositionEvent) => {
		const el = event.currentTarget as HTMLTextAreaElement;
		if (turn.asked.at(-1) === index) return;
		if (wordsOf(el.value).length > 1) spread(el, true);
	};

	return (
		<div class="word" style={{ width: `${boxWidth(word)}px` }}>
			{/* Не <input>: у него автозаполнение и менеджеры паролей. */}
			<textarea
				ref={ref}
				rows={1}
				wrap="off"
				spellcheck={false}
				autocomplete="off"
				autocapitalize="off"
				data-gramm="false"
				data-testid="practice-box"
				data-index={index}
				aria-label={t(`Word ${index + 1}`, `Слово ${index + 1}`)}
				value={turn.boxes[index] ?? ""}
				onInput={onInput}
				onCompositionEnd={onCompositionEnd}
			/>
			<span class="hint" aria-hidden="true">
				{drawHint(hint, word)}
			</span>
			<MuteWord index={index} runner={runner} />
		</div>
	);
}
