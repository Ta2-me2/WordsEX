import { type ReadonlySignal, signal } from "@preact/signals";
import type { Cue } from "./cues";
import { t } from "./i18n";

// Предложение записать аудио в конце серии (27j, решение пользователя 09.11.2026): досмотрел —
// если есть что записать, плашка «Save audio to Words?», как вопрос о платном переводе.

/** Сколько до конца видео — «конец серии» по времени (YouTube; Netflix без своих кнопок). */
export const END_BEFORE_MS = 30_000;

/**
 * Серия подошла к концу (правка пользователя 09.11.2026: «после последней реплики» — слишком рано):
 * сайт показал свои кнопки конца (Netflix: «Следующая серия», «Смотреть титры») или до конца
 * видео осталось 30 с; у коротких роликов — последние 10 %.
 */
export function episodeEnded(
	nowMs: number,
	durationMs: number | undefined,
	siteEnd = false,
): boolean {
	if (siteEnd) return true;
	if (durationMs === undefined || durationMs <= 0) return false;
	const before = Math.min(END_BEFORE_MS, durationMs * 0.1);
	return nowMs >= durationMs - before;
}

export type AudioPromptView =
	| { kind: "ask"; phrases: number }
	/** Права на запись нет: Chrome даёт его только после клавиши расширения. */
	| { kind: "shortcut"; phrases: number; shortcut: string }
	/** Идёт запись: записано, не вышло, всего; сколько примерно осталось. */
	| {
			kind: "recording";
			done: number;
			failed: number;
			total: number;
			leftMs?: number;
	  }
	| { kind: "done"; total: number; failed: number }
	/** Клавиша нажата, а записывать нечего: у всех фраз уже есть звук. */
	| { kind: "nothing" }
	| { kind: "error"; error: string };

export interface AudioPromptDeps {
	/** Настройка «предлагать запись в конце серии». */
	enabled(): boolean;
	/** Расширение включено на вкладке и рекламы нет. */
	active(): boolean;
	/** Серия вкладки и её реплики. */
	context(): { videoKey?: string; cues: readonly Cue[] };
	durationMs(): number | undefined;
	/** Сайт показывает свои кнопки конца серии (Netflix); нет — только по времени. */
	siteEnd?(): boolean;
	/**
	 * Мышь над плашкой — видео на паузе (успеть нажать до автоперехода); ушла — играет.
	 * `resume: false` — забыть свою паузу, не запуская видео (запись ведёт его сама).
	 */
	hold?(on: boolean, resume?: boolean): void;
	/** Сколько фраз ждут записи (`audioPlan`). */
	pending(videoKey: string): Promise<number>;
	/** Запустить сбор; ответ фона. */
	record(): Promise<{ ok: boolean; error?: string }>;
	/** Ошибка — нет права на запись (`noRight`). */
	noRight(error: string): boolean;
	/** Горячая клавиша сбора, как её показывает Chrome; пусто — не назначена. */
	shortcut(): Promise<string>;
}

/**
 * «Осталось ~20 с» (27j): до минуты — по 5 с, дальше — минуты; меньше 5 с — «почти всё».
 */
export function leftText(ms: number): string {
	if (ms < 5000) return t("almost done", "почти всё");
	if (ms < 60_000) {
		const s = Math.round(ms / 5000) * 5;
		return t(`about ${s} s left`, `осталось ~${s} с`);
	}
	const min = Math.round(ms / 60_000);
	return t(`about ${min} min left`, `осталось ~${min} мин`);
}

/** Плашка «готово» висит столько, потом прячется сама. */
const DONE_MS = 5000;

/**
 * Подсказка о записи: `tick` — на каждом кадре (сам себя прореживает), `progress` — от сборщика
 * на странице. Один раз на видео: закрыли или записали — до следующей серии не спрашиваем.
 */
export function createAudioPrompt(deps: AudioPromptDeps) {
	const view = signal<AudioPromptView | null>(null);
	const asked = new Set<string>();
	let checking = false;
	let lastTick = 0;
	let hideTimer: ReturnType<typeof setTimeout> | undefined;
	// Для какой серии висит вопрос: автопереход Netflix — вопрос про прежнюю серию убираем, иначе
	// «Record» записал бы уже новую.
	let shownFor: string | undefined;

	const hide = () => {
		clearTimeout(hideTimer);
		view.value = null;
	};

	return {
		view: view as ReadonlySignal<AudioPromptView | null>,

		/** Время видео: в конце серии — спросить, если есть что записывать. */
		tick(nowMs: number) {
			const wall = Date.now();
			if (wall - lastTick < 1000) return;
			lastTick = wall;
			const { videoKey } = deps.context();
			const current = view.peek();
			if (
				current &&
				(current.kind === "ask" || current.kind === "shortcut") &&
				shownFor !== videoKey
			)
				hide();
			if (checking || view.peek()) return;
			if (!videoKey || asked.has(videoKey)) return;
			if (!deps.enabled() || !deps.active()) return;
			if (!episodeEnded(nowMs, deps.durationMs(), deps.siteEnd?.())) return;
			asked.add(videoKey);
			checking = true;
			void deps
				.pending(videoKey)
				.then((phrases) => {
					if (phrases > 0 && deps.context().videoKey === videoKey) {
						shownFor = videoKey;
						view.value = { kind: "ask", phrases };
					}
				})
				.catch(() => undefined)
				.finally(() => {
					checking = false;
				});
		},

		/** «Record»: сбор идёт сам; нет права — показать клавишу. */
		async record() {
			const current = view.peek();
			const phrases = current && "phrases" in current ? current.phrases : 0;
			// Запись сама ведёт видео: наша пауза при наведении больше не наша.
			deps.hold?.(false, false);
			const answer = await deps.record().catch((e: unknown) => ({
				ok: false,
				error: String(e),
			}));
			if (answer.ok) return;
			const error = answer.error ?? "";
			if (deps.noRight(error))
				view.value = {
					kind: "shortcut",
					phrases,
					shortcut: await deps.shortcut().catch(() => ""),
				};
			else view.value = { kind: "error", error };
		},

		/** Ход сбора на этой вкладке (в том числе начатого клавишей). */
		progress(p: {
			done: number;
			failed: number;
			total: number;
			finished: boolean;
			leftMs?: number;
		}) {
			const videoKey = deps.context().videoKey;
			if (videoKey) asked.add(videoKey);
			clearTimeout(hideTimer);
			if (!p.finished) {
				view.value = {
					kind: "recording",
					done: p.done,
					failed: p.failed,
					total: p.total,
					...(p.leftMs !== undefined && { leftMs: p.leftMs }),
				};
				return;
			}
			view.value = { kind: "done", total: p.total, failed: p.failed };
			hideTimer = setTimeout(hide, DONE_MS);
		},

		/**
		 * Ответ фона на сбор, начатый клавишей (27j): ошибка или «нечего записывать» — видно на
		 * странице, а не только в панели. Удачный старт покажет `progress`.
		 */
		async result(answer: {
			ok: boolean;
			error?: string;
			done?: number;
			failed?: number;
		}) {
			const current = view.peek();
			const kind = current?.kind;
			// Сбор шёл на странице — его итог уже показал `progress`.
			if (kind === "recording" || kind === "done") return;
			clearTimeout(hideTimer);
			// Клавиша дошла, а права не дала (Dia, Л6): сырая ошибка Chrome не поможет — вопрос с
			// «Record», он попросит поделиться вкладкой.
			if (!answer.ok && deps.noRight(answer.error ?? "")) {
				const videoKey = deps.context().videoKey;
				const phrases =
					current && "phrases" in current
						? current.phrases
						: videoKey
							? await deps.pending(videoKey).catch(() => 0)
							: 0;
				if (videoKey) shownFor = videoKey;
				view.value = phrases ? { kind: "ask", phrases } : { kind: "nothing" };
				if (!phrases) hideTimer = setTimeout(hide, DONE_MS);
				return;
			}
			if (!answer.ok) view.value = { kind: "error", error: answer.error ?? "" };
			else if (!answer.done && !answer.failed) view.value = { kind: "nothing" };
			else return;
			hideTimer = setTimeout(hide, DONE_MS);
		},

		/** Мышь над плашкой с вопросом: держим видео, чтобы успеть ответить. */
		hover(inside: boolean) {
			const kind = view.peek()?.kind;
			if (kind !== "ask" && kind !== "shortcut") return;
			deps.hold?.(inside);
		},

		/** «Not now» и ×: больше на этом видео не спрашиваем. */
		dismiss: () => {
			deps.hold?.(false);
			hide();
		},

		/** Сменилась серия: прежняя плашка неуместна. */
		reset: hide,
	};
}

export type AudioPrompt = ReturnType<typeof createAudioPrompt>;
