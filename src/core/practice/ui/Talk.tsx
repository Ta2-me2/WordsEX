import { useLayoutEffect, useRef } from "preact/hooks";
import { Explanation } from "../../overlay/WordPopup";
import type { PracticeTalk } from "../talk";

/** Разговор о проверенной фразе (Д6): под вердиктом, лента — как в попапе. */
export function Talk({ talk }: { talk: PracticeTalk }) {
	const chat = talk.chat.value;
	const ref = useRef<HTMLDivElement>(null);
	const shown = chat !== null;
	useLayoutEffect(() => {
		const card = ref.current;
		if (!card) return;
		// Карточка под рядом слов: ответ растёт потоком, а панель держит его на виду.
		const follow = () => {
			const root = card.closest(".root");
			if (root) root.scrollTop = root.scrollHeight;
		};
		follow();
		const sizes = new ResizeObserver(follow);
		sizes.observe(card);
		return () => sizes.disconnect();
	}, [shown]);
	if (!chat) return null;
	return (
		<div ref={ref} class="talk" data-testid="practice-chat">
			<Explanation chat={chat} on={talk.on} />
		</div>
	);
}
