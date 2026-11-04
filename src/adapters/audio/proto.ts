import { browser } from "#imports";
import type { PeekRow } from "../../core/diary";
import type { ExportClip, ExportPack } from "../../core/export";
import type { VideoMeta } from "../../core/video";
import { fromBase64 } from "./pcm";
import type { RecordResult } from "./spike";
import { CLIP_PAD_MS } from "./timeline";

// Запись звука для карточек (этап 22): общее для фона, offscreen, панели и контент-скрипта.
// Стратегия B — «Собрать аудио» (DECISIONS п. 163); стратегия A (буфер) удалена.
// Только в dev и сборке E2E (`AUDIO_SPIKE`).
export const PROTO_CHANNEL = "words-ex:audio-proto";
/** Журнал клипов. */
export const PROTO_CLIPS_KEY = "words-ex:audio-proto";
export const PROTO_STATE_KEY = "words-ex:audio-proto-state";
export const PROTO_OPTIONS_KEY = "words-ex:audio-proto-options";
export const RING_S = 30;
/** 40 клипов по ~70 КБ в base64 — в пределах квоты `storage.session`. */
export const PROTO_CLIPS = 40;

export interface ProtoPhrase {
	videoKey: string;
	cueId: string;
	text: string;
	startMs: number;
	endMs: number;
}

export interface ProtoClip extends ProtoPhrase {
	at: number;
	ok: boolean;
	error?: string;
	fromMs?: number;
	toMs?: number;
	full?: boolean;
	waitedMs?: number;
	seconds?: number;
	peak?: number;
	rms?: number;
	codec?: "m4a" | "wav";
	bytes?: number;
	/** Клип в base64. */
	clip?: string;
}

export interface ProtoOptions {
	source: "tab" | "tone";
	/** Звук в кольце позже видео на столько мс. */
	shiftMs: number;
}

export interface ProtoState {
	ring: {
		tabId: number;
		source: "tab" | "tone";
		startedAt: number;
	} | null;
	collect: {
		tabId: number;
		done: number;
		failed: number;
		total: number;
		startedAt: number;
		finishedAt?: number;
	} | null;
}

/** Где резать: либо отрезок в абсолютном времени, либо причина отказа. */
export type ClipCut =
	| {
			fromMs: number;
			toMs: number;
			fromEpoch: number;
			toEpoch: number;
			full: boolean;
	  }
	| { error: string };

/** Перемотка раньше начала клипа: кусок успевает начаться, Netflix — долететь. */
export const PREROLL_MS = 500;
/** После конца клипа — запас до паузы. */
export const TAIL_MS = 150;

/** Шаг стратегии B: куда перемотать и до какого места играть. */
export interface CollectStep extends ProtoPhrase {
	seekMs: number;
	untilMs: number;
}

/** Шаги B: отмеченные фразы дневника с текстом, по времени. */
export function collectPlan(peeks: readonly PeekRow[]): CollectStep[] {
	return peeks
		.filter((peek) => peek.selected && peek.text.trim() !== "")
		.sort((a, b) => a.startMs - b.startMs)
		.map((peek) => ({
			videoKey: peek.videoKey,
			cueId: peek.cueId,
			text: peek.text,
			startMs: peek.startMs,
			endMs: peek.endMs,
			seekMs: Math.max(0, peek.startMs - CLIP_PAD_MS - PREROLL_MS),
			untilMs: peek.endMs + CLIP_PAD_MS + TAIL_MS,
		}));
}

export type ProtoRequest =
	| ({
			channel: typeof PROTO_CHANNEL;
			op: "clip";
			phrase: ProtoPhrase;
			waitedMs: number;
	  } & ClipCut)
	| {
			channel: typeof PROTO_CHANNEL;
			op: "ring-open";
			source: "tab" | "tone";
			streamId?: string;
	  }
	| { channel: typeof PROTO_CHANNEL; op: "ring-close" }
	| {
			channel: typeof PROTO_CHANNEL;
			op: "ring-cut";
			fromEpoch: number;
			toEpoch: number;
			shiftMs: number;
	  }
	| { channel: typeof PROTO_CHANNEL; op: "ring-ended"; error?: string }
	// Стратегия B: панель просит фон, фон отдаёт шаги странице (`collect-run`).
	| {
			channel: typeof PROTO_CHANNEL;
			op: "collect";
			tabId: number;
			streamId?: string;
			steps: CollectStep[];
	  }
	| { channel: typeof PROTO_CHANNEL; op: "collect-run"; steps: CollectStep[] }
	| { channel: typeof PROTO_CHANNEL; op: "collect-stop"; tabId?: number }
	| {
			channel: typeof PROTO_CHANNEL;
			op: "progress";
			done: number;
			failed: number;
			total: number;
	  };

export type RingOpenResult = {
	ok: boolean;
	error?: string;
	sampleRate?: number;
};

export function appendClip(
	clips: readonly ProtoClip[],
	clip: ProtoClip,
): ProtoClip[] {
	return [clip, ...clips].slice(0, PROTO_CLIPS);
}

const OPTION_DEFAULTS: ProtoOptions = { source: "tab", shiftMs: 0 };

const sessionGet = async <T>(key: string): Promise<T | undefined> =>
	(await browser.storage.session.get(key))[key] as T | undefined;

export async function readProtoClips(): Promise<ProtoClip[]> {
	return (await sessionGet<ProtoClip[]>(PROTO_CLIPS_KEY)) ?? [];
}

export async function readProtoState(): Promise<ProtoState> {
	return (
		(await sessionGet<ProtoState>(PROTO_STATE_KEY)) ?? {
			ring: null,
			collect: null,
		}
	);
}

export async function writeProtoState(state: ProtoState) {
	await browser.storage.session.set({ [PROTO_STATE_KEY]: state });
}

export async function readProtoOptions(): Promise<ProtoOptions> {
	return {
		...OPTION_DEFAULTS,
		...(await sessionGet<Partial<ProtoOptions>>(PROTO_OPTIONS_KEY)),
	};
}

export async function writeProtoOptions(patch: Partial<ProtoOptions>) {
	await browser.storage.session.set({
		[PROTO_OPTIONS_KEY]: { ...(await readProtoOptions()), ...patch },
	});
}

/** Пакет клипов для Words: проверка, что запись играет в карточке. */
export function protoPack(clips: readonly ProtoClip[]): ExportPack {
	const video: VideoMeta = {
		platform: "netflix",
		videoId: "audio-proto",
		title: "Words EX · прототип звука",
		durationMs: 0,
	};
	const files = new Map<string, ExportClip>();
	const phrases: ExportPack["phrases"][number][] = [];
	for (const clip of clips) {
		if (!clip.ok || !clip.clip) continue;
		const key = `c${phrases.length}`;
		files.set(key, {
			bytes: fromBase64(clip.clip),
			ext: clip.codec ?? "m4a",
			...(clip.seconds !== undefined && { seconds: clip.seconds }),
		});
		phrases.push({
			text: clip.text,
			startMs: clip.startMs,
			firstAt: clip.at,
			audioKey: key,
			translation: `Прототип, ${clip.seconds?.toFixed(1) ?? "?"} с`,
		});
	}
	return { video, words: [], phrases, clips: files };
}

export type { RecordResult };
