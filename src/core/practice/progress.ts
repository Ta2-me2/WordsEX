import {
	effect,
	type ReadonlySignal,
	type Signal,
	signal,
} from "@preact/signals";
import { isComplete, nextRoundOf } from "./game";
import {
	type PracticePatch,
	type PracticeRow,
	type PracticeStore,
	saveRun,
	type Totals,
} from "./memory";
import type { PracticeRunner } from "./runner";
import type { Muted } from "./sounds";

/** Память одной игры: что было на этом видео и запись ответов по ходу. */
export interface PracticeProgress {
	row: ReadonlySignal<PracticeRow | null>;
	/** Запись видео прочитана (или её нет). */
	ready: ReadonlySignal<boolean>;
	/** Рекорд видео; `fresh` — поставлен в этой игре. */
	best: ReadonlySignal<{ value: number; fresh: boolean } | null>;
	/** Звать до первого шага игры; `fresh` — новый проход. */
	begin(totals: Totals, fresh: boolean): void;
	setBlur(on: boolean): void;
	/** Вернуть убранное: что осталось убранным. */
	setMuted(muted: Muted): void;
	destroy(): void;
}

export function createProgress(deps: {
	store: PracticeStore;
	trackKey: ReadonlySignal<string | null>;
	runner: Pick<PracticeRunner, "listen">;
	blur: Signal<boolean>;
}): PracticeProgress {
	const { store, trackKey, blur } = deps;
	const row = signal<PracticeRow | null>(null);
	const ready = signal(false);
	const best = signal<{ value: number; fresh: boolean } | null>(null);
	let closed = false;
	let touched = false;
	let unsaved = false;
	// Ключ и счёт игры: замерли на «Start».
	let playing: { key: string; totals: Totals; restart: boolean } | null = null;

	const patch = (key: string, change: PracticePatch) => {
		// Порядок записей держат сообщения и транзакция в фоне.
		void store
			.patchPractice(key, change)
			.catch((error: unknown) =>
				console.warn("[Words EX] прогресс Practice не записался", error),
			);
	};
	const load = async (key: string) => {
		const saved = await store.getPractice(key).catch((error: unknown) => {
			console.warn("[Words EX] прогресс Practice не прочитался", error);
			return null;
		});
		if (closed || trackKey.peek() !== key) return;
		row.value = saved;
		if (saved?.best !== undefined && !playing)
			best.value = { value: saved.best, fresh: false };
		if (!touched && saved?.blur !== undefined) blur.value = saved.blur;
		ready.value = true;
	};
	const stop = effect(() => {
		const key = trackKey.value;
		row.value = null;
		ready.value = false;
		if (!playing) best.value = null;
		if (key === null) return;
		if (unsaved) {
			unsaved = false;
			patch(key, { blur: blur.peek() });
		}
		void load(key);
	});

	deps.runner.listen(({ game, deck, effects }) => {
		if (closed || !playing) return;
		const { key, totals, restart } = playing;
		const muted = effects.find((item) => item.type === "mute")?.muted;
		if (muted && effects.every((item) => item.type !== "finished")) {
			// Ответа нет: новый проход прежнее место ещё не тронул.
			patch(key, { muted });
			return;
		}
		const told = effects.some(
			({ type }) => type === "record" || type === "finished",
		);
		// Новый проход до первого ответа прежнее место не трогает.
		if (restart && !told) return;
		const change: PracticePatch = {
			...(restart && { restart }),
			...(muted && { muted }),
		};
		playing.restart = false;
		for (const item of effects) {
			if (item.type === "record") {
				const { key, right, asked, correct } = item.answer;
				change.answer = { key, right };
				if (game.mode !== "clip") continue;
				totals.asked += asked;
				totals.correct += correct;
			} else if (item.type === "finished") {
				const whole =
					item.mode === "clip" &&
					nextRoundOf(game, deck) === null &&
					isComplete(game, deck);
				if (!whole || !totals.full || !totals.asked) continue;
				const value = totals.correct / totals.asked;
				change.best = value;
				if (value > (best.peek()?.value ?? -1))
					best.value = { value, fresh: true };
			}
		}
		change.run = saveRun(game, deck, totals);
		patch(key, change);
	});

	return {
		row,
		ready,
		best,
		begin(totals, fresh) {
			const key = trackKey.peek();
			if (key !== null)
				playing = { key, totals: { ...totals }, restart: fresh };
		},
		setBlur(on) {
			blur.value = on;
			touched = true;
			const key = trackKey.peek();
			if (key === null) unsaved = true;
			else patch(key, { blur: on });
		},
		setMuted(muted) {
			const saved = row.peek();
			if (!saved) return;
			row.value = { ...saved, muted };
			patch(saved.key, { muted });
		},
		destroy() {
			closed = true;
			stop();
		},
	};
}
