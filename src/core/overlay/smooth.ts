import { useEffect, useState } from "preact/hooks";

// Текст ответа появляется плавно, как в чатах с нейросетями (27c), но быстро: ответ короткий и
// приходит за секунду. Показанное догоняет пришедшее за ~0.15 с, не медленнее 300 знаков в секунду.

const CATCH_UP_MS = 150;
const MIN_CHARS_PER_S = 300;

/** Сколько знаков показывать через `dt` мс, если показано `shown` из `total`. */
export function nextShown(shown: number, total: number, dt: number): number {
	if (shown >= total) return total;
	const left = total - shown;
	const step = Math.max(
		(left * dt) / CATCH_UP_MS,
		(MIN_CHARS_PER_S * dt) / 1000,
		1,
	);
	return Math.min(total, shown + Math.ceil(step));
}

const reduced = () =>
	typeof matchMedia === "function" &&
	matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Начало `text`, растущее плавно: по шагу на кадр. Пришёл текст, который не продолжает показанный
 * (другое объяснение), — показ с начала. `active: false` — очередь ещё не дошла: пусто, стоит.
 */
export function useSmoothText(text: string, active = true): string {
	const [state, setState] = useState({ text: "", shown: 0 });
	const shown = text.startsWith(state.text.slice(0, state.shown))
		? Math.min(state.shown, text.length)
		: 0;
	useEffect(() => {
		if (!active || shown >= text.length) return;
		if (reduced()) {
			setState({ text, shown: text.length });
			return;
		}
		const start = performance.now();
		const frame = requestAnimationFrame((now) =>
			setState({
				text,
				shown: nextShown(shown, text.length, Math.max(16, now - start)),
			}),
		);
		return () => cancelAnimationFrame(frame);
	}, [text, shown, active]);
	return active ? text.slice(0, shown) : "";
}
