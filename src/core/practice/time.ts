import type { LangCode } from "../languages";
import type { PracticeRunner } from "./runner";

// Время игры — в статистику Words (М10, BRIDGE.md «Время Practice»).

/** Время, записанное за один местный день. */
export interface PracticeTime {
	learningCode: LangCode;
	nativeCode: LangCode;
	/** Местный день человека, `ГГГГ-ММ-ДД`. */
	day: string;
	ms: number;
}

/** Столько ждём после последнего ответа. Больше минуты: чаще раза в минуту фон не шлёт. */
export const SEND_AFTER_MS = 61_000;

export function localDay(at: number): string {
	const date = new Date(at);
	const two = (n: number) => String(n).padStart(2, "0");
	return [
		String(date.getFullYear()).padStart(4, "0"),
		two(date.getMonth() + 1),
		two(date.getDate()),
	].join("-");
}

export function keepTime(deps: {
	runner: Pick<PracticeRunner, "listen">;
	add(time: PracticeTime): Promise<void>;
	/** «Meanings in» сейчас. */
	native(): LangCode;
	/** Изучаемый язык игры (Я1). Нет — английский; язык клипа подключит Я8. */
	learning?: () => LangCode;
	/** Повод фону отправить накопленное. */
	send(): void;
	now?: () => number;
}): { destroy(): void } {
	const now = deps.now ?? Date.now;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let last: Promise<void> | null = null;

	deps.runner.listen(({ effects }) => {
		// Ответ записан один раз — на «Next»; поправки «Check» сюда не доходят.
		let ms = 0;
		for (const item of effects)
			if (item.type === "record") ms += item.answer.ms;
		if (!(ms > 0)) return;
		const nativeCode = deps.native();
		const day = localDay(now());
		last = deps
			.add({ learningCode: deps.learning?.() ?? "en", nativeCode, day, ms })
			.catch((error: unknown) =>
				console.warn("[Words EX] время Practice не записалось", error),
			);
		clearTimeout(timer);
		timer = setTimeout(() => {
			last = null;
			deps.send();
		}, SEND_AFTER_MS);
	});

	return {
		/** Игру закрыли. Таймер остаётся: сейчас отправка могла бы попасть в ту же минуту. */
		destroy() {
			void last?.then(deps.send);
			last = null;
		},
	};
}
