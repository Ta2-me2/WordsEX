import { browser } from "#imports";
import type { ExportPack } from "../../core/export";
import type { VideoMeta } from "../../core/video";

// Спайк звука (этап 21): общее для фона, offscreen, панели и контент-скрипта. Стенд работает
// только в `npm run dev` и сборке E2E.
export const AUDIO_SPIKE = import.meta.env.DEV || !!import.meta.env.WXT_E2E;

/** Звук есть, если пик не ниже этого. */
export const HEARD_PEAK = 0.01;
export const SPIKE_CHANNEL = "words-ex:audio-spike";
export const SPIKE_RUNS_KEY = "words-ex:audio-spike";
export const SPIKE_OPTIONS_KEY = "words-ex:audio-spike-options";
export const SPIKE_COMMAND = "audio-spike";
export const SPIKE_RUNS = 10;

export type Gesture =
	| "icon"
	| "hotkey"
	| "panel"
	| "player"
	| "display"
	| "test"
	| "timer";

export const GESTURE_LABEL: Record<Gesture, string> = {
	icon: "иконка",
	hotkey: "горячая клавиша",
	panel: "кнопка в панели",
	player: "кнопка в плеере",
	display: "getDisplayMedia",
	test: "тон",
	timer: "по таймеру, без клика",
};

export interface SpikeOptions {
	seconds: 4 | 20;
	wav: boolean;
	icon: boolean;
}

/** Ответ offscreen и итог `display`. */
export interface RecordResult {
	ok: boolean;
	error?: string;
	sampleRate?: number;
	seconds?: number;
	peak?: number;
	rms?: number;
	aacSupported?: boolean;
	codec?: "m4a" | "wav";
	encodeMs?: number;
	bytes?: number;
	/** Клип в base64. */
	clip?: string;
}

export interface SpikeRun extends RecordResult {
	at: number;
	gesture: Gesture;
	source: "tab" | "display" | "tone";
	host: string;
}

export type SpikeRequest =
	| {
			channel: typeof SPIKE_CHANNEL;
			op: "capture";
			gesture: Gesture;
			source: "tab" | "tone";
			tabId?: number;
			streamId?: string;
	  }
	| {
			channel: typeof SPIKE_CHANNEL;
			op: "report";
			run: Omit<SpikeRun, "host">;
			tabId?: number;
	  }
	| {
			channel: typeof SPIKE_CHANNEL;
			op: "record";
			source: "tab" | "tone";
			streamId?: string;
			seconds: number;
			wav: boolean;
	  }
	| { channel: typeof SPIKE_CHANNEL; op: "icon"; on: boolean };

export function appendRun(
	runs: readonly SpikeRun[],
	run: SpikeRun,
): SpikeRun[] {
	return [run, ...runs].slice(0, SPIKE_RUNS);
}

const DEFAULTS: SpikeOptions = { seconds: 4, wav: false, icon: false };

export async function readOptions(): Promise<SpikeOptions> {
	const got = (await browser.storage.session.get(SPIKE_OPTIONS_KEY))[
		SPIKE_OPTIONS_KEY
	] as Partial<SpikeOptions> | undefined;
	return { ...DEFAULTS, ...got };
}

export async function writeOptions(patch: Partial<SpikeOptions>) {
	await browser.storage.session.set({
		[SPIKE_OPTIONS_KEY]: { ...(await readOptions()), ...patch },
	});
}

export async function readRuns(): Promise<SpikeRun[]> {
	const got = (await browser.storage.session.get(SPIKE_RUNS_KEY))[
		SPIKE_RUNS_KEY
	] as SpikeRun[] | undefined;
	return got ?? [];
}

const VIDEO: VideoMeta = {
	platform: "netflix",
	videoId: "audio-spike",
	title: "Words EX · проверка звука",
	durationMs: 0,
};

/** Пакет с одним клипом для Words. */
export function spikePack(run: SpikeRun, bytes: Uint8Array): ExportPack {
	const stamp = new Date(run.at).toISOString().replace(/\.\d{3}Z$/, "Z");
	return {
		video: VIDEO,
		words: [],
		phrases: [
			{
				text: `Words EX: проверка звука ${stamp}`,
				startMs: 0,
				firstAt: run.at,
				audioKey: "spike",
				translation: "Проверка звука",
			},
		],
		clips: new Map([
			[
				"spike",
				{
					bytes,
					ext: run.codec ?? "m4a",
					...(run.seconds !== undefined && { seconds: run.seconds }),
				},
			],
		]),
	};
}
