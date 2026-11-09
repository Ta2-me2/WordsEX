import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

const keyOf = (id: string) => `words-ex:open-${id}`;

function readOpen(id: string): boolean {
	try {
		return localStorage.getItem(keyOf(id)) === "1";
	} catch {
		return false;
	}
}

function save(id: string, open: boolean) {
	try {
		localStorage.setItem(keyOf(id), open ? "1" : "0");
	} catch {
		// Хранилище закрыто — просто не запомним.
	}
}

/**
 * Сворачиваемый блок панели (27g): по умолчанию свёрнут, раскрытый остаётся раскрытым — панель
 * помнит это в своём `localStorage` (удобство одного человека, не настройка).
 */
export function Fold({
	id,
	title,
	count,
	testId,
	children,
}: {
	id: string;
	title: string;
	count: number;
	testId: string;
	children: ComponentChildren;
}) {
	// `open` ведёт браузер: управляемый атрибут спорил бы с кликом, пока список дорисовывается.
	const ref = useRef<HTMLDetailsElement>(null);
	useLayoutEffect(() => {
		const details = ref.current;
		if (!details) return;
		details.open = readOpen(id);
		// Запоминаем сразу по клику: `toggle` приходит позже, а список может успеть перерисоваться.
		const summary = details.querySelector("summary");
		const click = () => save(id, !details.open);
		summary?.addEventListener("click", click);
		return () => summary?.removeEventListener("click", click);
	}, [id]);
	return (
		<details
			ref={ref}
			class="fold"
			data-testid={`${testId}-fold`}
			onToggle={(e) => save(id, e.currentTarget.open)}
		>
			<summary>
				<h3 data-testid={testId}>
					{title}
					{count ? <span class="count"> {count}</span> : null}
				</h3>
			</summary>
			{children}
		</details>
	);
}
