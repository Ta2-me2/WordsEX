import { browser } from "#imports";
import { type AudioLine, clipBounds } from "../../core/audio-plan";
import type { Cue } from "../../core/cues";

// «Собрать аудио» (F8): общее для фона, offscreen, панели и страницы.
export const AUDIO_CHANNEL = "words-ex:audio";
export const COLLECT_STATE_KEY = "words-ex:audio-collect";
/** Только в сборке E2E: `"tone"` вместо звука вкладки. */
export const AUDIO_SOURCE_KEY = "words-ex:audio-source";
/** Имя команды в манифесте (`wxt.config.ts`). */
export const COLLECT_COMMAND = "collect-audio";

export const RING_S = 30;
/** Перемотка раньше начала клипа: кусок успевает начаться, Netflix — долететь. */
export const PREROLL_MS = 500;
/** После конца клипа — запас до паузы. */
export const TAIL_MS = 150;
/**
 * Звук в кольце позже видео: начало клипа берём на столько позже. Конец без сдвига: сдвинутый
 * конец захватывал бы те же миллисекунды следующей фразы (проверка этапа 22).
 */
export const START_SHIFT_MS = 100;
export const END_SHIFT_MS = 0;
/** YouTube: конец клипа без поправки захватывал ~100 мс следующей фразы (проверка 23c); Netflix — ровно. */
export const YOUTUBE_END_SHIFT_MS = -100;
export const endShiftFor = (url: string | undefined) =>
	url && /^https?:\/\/([^/]+\.)?youtube\.com\//.test(url)
		? YOUTUBE_END_SHIFT_MS
		: END_SHIFT_MS;
/**
 * Пауза между открытием кольца и первой перемоткой: клип первой фразы не должен начинаться
 * раньше, чем кольцо начало писать (фраза с 0:00 падала «вышло из буфера»).
 */
export const RING_WARMUP_MS = 1000;
/** Звук есть, если пик не ниже этого. */
export const HEARD_PEAK = 0.01;

/** Сверх проигрывания фразы: перемотка, догрузка, вырезка и кодирование клипа — на глаз. */
export const STEP_OVERHEAD_MS = 800;

/** Сколько займёт шаг сбора по плану: проигрывание от перемотки до конца плюс накладные. */
export const stepPlanMs = (step: { seekMs: number; untilMs: number }) =>
	Math.max(0, step.untilMs - step.seekMs) + STEP_OVERHEAD_MS;

/**
 * Сколько ещё ждать (27j): план оставшихся шагов, поправленный на настоящий темп — отношение
 * прошедшего времени к плану пройденных шагов (сайт догружает, клипы кодируются дольше).
 */
export function estimateLeftMs(
	plans: readonly number[],
	processed: number,
	elapsedMs: number,
): number {
	const sum = (from: number, to: number) =>
		plans.slice(from, to).reduce((a, b) => a + b, 0);
	const past = sum(0, processed);
	const pace = processed > 0 && past > 0 ? elapsedMs / past : 1;
	return Math.max(0, Math.round(sum(processed, plans.length) * pace));
}

/** Ответ offscreen на `ring-cut`. */
export interface CutResult {
	ok: boolean;
	error?: string;
	sampleRate?: number;
	seconds?: number;
	peak?: number;
	rms?: number;
	codec?: "m4a" | "wav";
	bytes?: number;
	/** Клип в base64. */
	clip?: string;
}

/** Шаг сбора: куда перемотать и до какого места играть. */
export interface CollectStep extends AudioLine {
	fromMs: number;
	toMs: number;
	seekMs: number;
	untilMs: number;
}

/** Шаги по времени; границы клипа — по соседним фразам сессии. */
export function toSteps(
	lines: readonly AudioLine[],
	cues: readonly Cue[],
): CollectStep[] {
	return lines
		.map((line) => {
			const { fromMs, toMs } = clipBounds(line, cues);
			return {
				...line,
				fromMs,
				toMs,
				seekMs: Math.max(0, fromMs - PREROLL_MS),
				untilMs: toMs + TAIL_MS,
			};
		})
		.sort((a, b) => a.startMs - b.startMs);
}

export interface CollectState {
	tabId: number;
	videoKey: string;
	total: number;
	done: number;
	failed: number;
	startedAt: number;
	finishedAt?: number;
	error?: string;
	/** Сколько примерно осталось, мс (27j). */
	leftMs?: number;
	/** Кольцо на странице (27j): `ring-*` идут вкладке. */
	via?: "page";
}

/** Ошибка `getMediaStreamId`: расширение не «вызвано» на странице (SPEC F8). */
export const noRight = (error: string) =>
	error.includes("activeTab") || error.includes("has not been invoked");

export type CollectRequest =
	| {
			channel: typeof AUDIO_CHANNEL;
			op: "collect";
			/** Нет — вкладка, приславшая запрос (плашка в конце серии, 27j). */
			tabId?: number;
			streamId?: string;
			/** Звук страницы (`getDisplayMedia`, 27j): кольцо уже открыто на вкладке. */
			via?: "page";
	  }
	| {
			channel: typeof AUDIO_CHANNEL;
			op: "collect-run";
			videoKey: string;
			lines: AudioLine[];
	  }
	| { channel: typeof AUDIO_CHANNEL; op: "collect-stop"; tabId?: number }
	/** Горячая клавиша сбора для плашки на странице (27j): `commands` в контент-скрипте нет. */
	| { channel: typeof AUDIO_CHANNEL; op: "shortcut" }
	/** Чем кончился сбор, начатый клавишей (27j): плашка на странице покажет ошибку. */
	| {
			channel: typeof AUDIO_CHANNEL;
			op: "collect-result";
			ok: boolean;
			error?: string;
			done?: number;
			failed?: number;
	  }
	| {
			channel: typeof AUDIO_CHANNEL;
			op: "progress";
			done: number;
			failed: number;
			total: number;
			error?: string;
			leftMs?: number;
	  }
	| ({
			channel: typeof AUDIO_CHANNEL;
			op: "clip";
			line: AudioLine;
	  } & ({ fromEpoch: number; toEpoch: number } | { error: string }))
	| {
			channel: typeof AUDIO_CHANNEL;
			op: "ring-open";
			/** `page` — кольцо на вкладке (`page-ring.ts`), запрос идёт ей, а не offscreen. */
			source: "tab" | "tone" | "page";
			streamId?: string;
	  }
	| { channel: typeof AUDIO_CHANNEL; op: "ring-close" }
	/**
	 * Открыть кольцо звука страницы в верхнем кадре вкладки (Л6): из чужого iframe «поделиться
	 * вкладкой» нельзя (`display-capture`), а нажатие в кадре засчитывается и верхней странице.
	 */
	| { channel: typeof AUDIO_CHANNEL; op: "page-ring-open" }
	| {
			channel: typeof AUDIO_CHANNEL;
			op: "ring-cut";
			fromEpoch: number;
			toEpoch: number;
			fromShiftMs: number;
			toShiftMs: number;
	  }
	| { channel: typeof AUDIO_CHANNEL; op: "ring-ended"; error?: string };

export type RingOpenResult = {
	ok: boolean;
	error?: string;
	sampleRate?: number;
};

const sessionGet = async <T>(key: string): Promise<T | undefined> =>
	(await browser.storage.session.get(key))[key] as T | undefined;

export const readCollectState = () =>
	sessionGet<CollectState>(COLLECT_STATE_KEY);

export async function writeCollectState(state: CollectState | null) {
	if (state) await browser.storage.session.set({ [COLLECT_STATE_KEY]: state });
	else await browser.storage.session.remove(COLLECT_STATE_KEY);
}

/** Звук вкладки; тон — только в сборке E2E, где `tabCapture` без вызова расширения недоступен. */
export async function readAudioSource(): Promise<"tab" | "tone"> {
	if (!import.meta.env.WXT_E2E) return "tab";
	return (await sessionGet<string>(AUDIO_SOURCE_KEY)) === "tone"
		? "tone"
		: "tab";
}
