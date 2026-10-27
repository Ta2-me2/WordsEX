import type { ReadonlySignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import type { WordCard } from "../word-card";
import { isolate } from "./power";

/** Что показывает попап: карточка слова под мышью и где оно в плашке. */
export interface PopupView {
	/** Середина слова от левого края плашки, px. */
	left: number;
	/** Верх слова от верха плашки, px: попап встаёт над самим словом, а не над плашкой. */
	top: number;
	card: WordCard | { kind: "loading"; word: string };
	/** Перевод слова без статьи: `undefined` — ещё переводится, `null` — нечем. */
	fallback?: string | null;
}

export interface PopupHandlers {
	/** Мышь на попапе: не закрывать. */
	keep(): void;
	/** Мышь ушла с попапа. */
	leave(): void;
}

// Только перевод, по слову в строке (живая проверка 14a): само слово и так видно под попапом.
function lines(view: PopupView): string[] {
	const { card } = view;
	if (card.kind === "words") return card.words;
	if (card.kind === "note") return [card.note];
	if (card.kind === "loading") return ["…"];
	if (view.fallback === undefined) return ["…"];
	return [view.fallback ?? "нет в словаре"];
}

/** Попап слова (F5, слой 1): над плашкой, по середине слова. Клики до плеера не доходят. */
export function WordPopup({
	view,
	on,
}: {
	view: ReadonlySignal<PopupView | null>;
	on: PopupHandlers;
}) {
	const ref = useRef<HTMLDivElement>(null);
	const current = view.value;
	const shown = Boolean(current);
	useEffect(() => {
		if (ref.current) isolate(ref.current);
	}, [shown]);
	if (!current) return null;
	return (
		<div
			ref={ref}
			class="pop"
			data-testid="word-popup"
			data-state={current.card.kind}
			data-word={current.card.word}
			style={{ left: `${current.left}px`, top: `${current.top}px` }}
			onPointerEnter={on.keep}
			onPointerLeave={on.leave}
		>
			{lines(current).map((line) => (
				<div
					class={current.card.kind === "note" ? "ru-word note" : "ru-word"}
					key={line}
				>
					{line}
				</div>
			))}
		</div>
	);
}
