import { computed, type ReadonlySignal, signal } from "@preact/signals";
import { browser } from "#imports";
import { fromBase64, toBase64 } from "../adapters/audio/pcm";
import type {
	SavedWord,
	WordRefine,
	WordRow,
	WordStore,
} from "../core/collection";
import type { Cue } from "../core/cues";
import type { DiaryStore, NewPeek, PeekRow } from "../core/diary";
import {
	DICTS_KEY,
	type DictState,
	type DictStates,
	dictStatesOf,
} from "../core/dict-state";
import type { DictEntry } from "../core/dictionary";
import type { ExportClip, ExportDraft, ExportStore } from "../core/export";
import type {
	KnownImport,
	KnownLemma,
	KnownStore,
	KnownSummary,
	KnownTerms,
} from "../core/known";
import type { LangCode } from "../core/languages";
import type {
	CueFixer,
	TranslationStore,
	VideoOffsetStore,
	VideoStore,
	WordLookup,
} from "../core/ports";
import type {
	PracticePatch,
	PracticeRow,
	PracticeStore,
} from "../core/practice/memory";
import type { ExplanationRow, LookupRow, SceneStore } from "../core/scene";
import type { SubtitleStore, SubtitlesDraft } from "../core/subtitles";
import type {
	BatchMark,
	CueTranslation,
	Prep,
	TranslationHead,
	TranslationRecord,
} from "../core/translation";
import type { UsageTotal } from "../core/usage";
import type { TrackRecord, VideoMeta, VideoNames } from "../core/video";
import type { VideoRow } from "./schema";

// Контент-скрипт → фон: БД живёт в фоне, в origin расширения (DECISIONS п. 42).
// Клиент без Dexie: в контент-скрипт на чужой странице она не попадает.
export type DbRequest =
	| { channel: "words-ex:db"; op: "openVideo"; meta: VideoMeta }
	| { channel: "words-ex:db"; op: "getVideo"; key: string }
	| {
			channel: "words-ex:db";
			op: "renameVideo";
			key: string;
			names: VideoNames;
	  }
	| { channel: "words-ex:db"; op: "setVideoOffset"; key: string; ms: number }
	| { channel: "words-ex:db"; op: "getPractice"; key: string }
	| {
			channel: "words-ex:db";
			op: "patchPractice";
			key: string;
			patch: PracticePatch;
	  }
	| { channel: "words-ex:db"; op: "getTrack"; key: string }
	| { channel: "words-ex:db"; op: "putTrack"; track: TrackRecord }
	| { channel: "words-ex:db"; op: "getTranslation"; key: string }
	| {
			channel: "words-ex:db";
			op: "putTranslated";
			head: TranslationHead;
			byCue: Record<string, CueTranslation>;
			batch: BatchMark;
	  }
	| {
			channel: "words-ex:db";
			op: "putPrepared";
			head: TranslationHead;
			prep: Prep;
	  }
	| { channel: "words-ex:db"; op: "usageOf"; videoKey: string }
	| {
			channel: "words-ex:db";
			op: "lookupWords";
			words: string[];
			/** Язык дорожки (Я6); нет или `en` — английский словарь. */
			lang?: LangCode;
	  }
	| { channel: "words-ex:db"; op: "ensureDict"; lang: LangCode }
	| { channel: "words-ex:db"; op: "getLookup"; key: string }
	| { channel: "words-ex:db"; op: "putLookup"; row: LookupRow }
	| { channel: "words-ex:db"; op: "getExplanation"; key: string }
	| { channel: "words-ex:db"; op: "putExplanation"; row: ExplanationRow }
	| { channel: "words-ex:db"; op: "addWord"; row: WordRow }
	| { channel: "words-ex:db"; op: "savedWords" }
	| { channel: "words-ex:db"; op: "wordsOf"; videoKey: string }
	| { channel: "words-ex:db"; op: "updateWord"; id: string; meaning: string }
	| {
			channel: "words-ex:db";
			op: "refineWord";
			id: string;
			from: string;
			patch: WordRefine;
	  }
	| { channel: "words-ex:db"; op: "deleteWord"; id: string }
	| { channel: "words-ex:db"; op: "wordReady"; id: string }
	| { channel: "words-ex:db"; op: "recentVideos"; limit: number }
	| { channel: "words-ex:db"; op: "audioClip"; key: string }
	| { channel: "words-ex:db"; op: "notePeek"; peek: NewPeek }
	| { channel: "words-ex:db"; op: "peeksOf"; videoKey: string }
	| {
			channel: "words-ex:db";
			op: "setPeekSelected";
			key: string;
			selected: boolean;
	  }
	| {
			channel: "words-ex:db";
			op: "exportDraft";
			videoKey: string;
			all: boolean;
	  }
	| {
			channel: "words-ex:db";
			op: "subtitlesDraft";
			videoKey: string;
			/** Язык дорожки на вкладке сейчас (Я8b). */
			lang?: LangCode;
	  }
	| {
			channel: "words-ex:db";
			op: "subtitlesLang";
			videoKey: string;
			lang?: LangCode;
	  }
	| { channel: "words-ex:db"; op: "knownLemmas" }
	| { channel: "words-ex:db"; op: "fixOcr"; cues: Cue[] }
	| {
			channel: "words-ex:db";
			op: "importKnown";
			terms: KnownTerms;
			file: string;
	  }
	| {
			channel: "words-ex:db";
			op: "markExported";
			wordIds: string[];
			peekKeys: string[];
	  };

/** Клип в сообщении: байты идут base64 (сообщения `runtime` сериализуются в JSON). */
export interface WireClip {
	data: string;
	ext: "m4a" | "wav";
	seconds?: number;
}

export const clipToWire = (clip: ExportClip): WireClip => ({
	data: toBase64(clip.bytes),
	ext: clip.ext,
	...(clip.seconds !== undefined && { seconds: clip.seconds }),
});

export const clipFromWire = (wire: WireClip): ExportClip => ({
	bytes: fromBase64(wire.data),
	ext: wire.ext,
	...(wire.seconds !== undefined && { seconds: wire.seconds }),
});

export const clipsToWire = (clips: Record<string, ExportClip>) =>
	Object.fromEntries(
		Object.entries(clips).map(([key, clip]) => [key, clipToWire(clip)]),
	);

export const clipsFromWire = (clips: Record<string, WireClip>) =>
	Object.fromEntries(
		Object.entries(clips).map(([key, clip]) => [key, clipFromWire(clip)]),
	);

/** Черновик экспорта по сети: клипы base64. */
export type WireDraft = Omit<ExportDraft, "clips"> & {
	clips: Record<string, WireClip>;
};

export type DbResponse =
	| { ok: true; value: unknown }
	| { ok: false; error: string };

export const CHANNEL = "words-ex:db";

async function call(req: DbRequest): Promise<unknown> {
	const res = (await browser.runtime.sendMessage(req)) as
		| DbResponse
		| undefined;
	if (!res) throw new Error("фон не ответил");
	if (!res.ok) throw new Error(res.error);
	return res.value;
}

// Состояния словарей языков (Я6): пишет фон, вкладки и панель читают из `storage.local`.
let dictStates: ReadonlySignal<DictStates> | null = null;
const perLang = new Map<LangCode, ReadonlySignal<DictState | undefined>>();

function watchDictStates(): ReadonlySignal<DictStates> {
	if (dictStates) return dictStates;
	const states = signal<DictStates>({});
	browser.storage.local.get(DICTS_KEY).then(
		(saved) => {
			states.value = dictStatesOf(saved[DICTS_KEY]);
		},
		() => undefined,
	);
	browser.storage.local.onChanged.addListener((changes) => {
		const change = changes[DICTS_KEY];
		if (change) states.value = dictStatesOf(change.newValue);
	});
	dictStates = states;
	return states;
}

/** Состояние словаря языка — сигналом. */
export function dictStateOf(
	lang: LangCode,
): ReadonlySignal<DictState | undefined> {
	let one = perLang.get(lang);
	if (!one) {
		const all = watchDictStates();
		one = computed(() => all.value[lang]);
		perLang.set(lang, one);
	}
	return one;
}

/** Что панель читает из БД: видео и его токены (F12 «Серия»). */
export interface LibraryReader {
	getVideo(key: string): Promise<VideoRow | null>;
	/** Названия из панели «Серия» (Л6). */
	renameVideo(key: string, names: VideoNames): Promise<VideoRow>;
	usageOf(videoKey: string): Promise<UsageTotal>;
	wordsOf(videoKey: string): Promise<WordRow[]>;
	updateWord(id: string, meaning: string): Promise<void>;
	deleteWord(id: string): Promise<void>;
	recentVideos(limit: number): Promise<VideoRow[]>;
	peeksOf(videoKey: string): Promise<PeekRow[]>;
	audioClip(key: string): Promise<ExportClip | null>;
	setPeekSelected(key: string, selected: boolean): Promise<void>;
}

/** В контент-скрипте и панели: хранилище через сообщения фону. */
export function createDbClient(): VideoStore &
	VideoOffsetStore &
	TranslationStore &
	LibraryReader &
	WordLookup &
	WordStore &
	SceneStore &
	DiaryStore &
	ExportStore &
	KnownStore &
	KnownImport &
	SubtitleStore &
	PracticeStore &
	CueFixer {
	return {
		fixOcr: async (cues) =>
			(await call({
				channel: CHANNEL,
				op: "fixOcr",
				cues: [...cues],
			})) as Cue[],
		subtitlesDraft: async (videoKey, lang) =>
			(await call({
				channel: CHANNEL,
				op: "subtitlesDraft",
				videoKey,
				...(lang && { lang }),
			})) as SubtitlesDraft | null,
		subtitlesLang: async (videoKey, lang) =>
			(await call({
				channel: CHANNEL,
				op: "subtitlesLang",
				videoKey,
				...(lang && { lang }),
			})) as LangCode,
		knownLemmas: async () =>
			(await call({ channel: CHANNEL, op: "knownLemmas" })) as KnownLemma[],
		importKnown: async (terms, file) =>
			(await call({
				channel: CHANNEL,
				op: "importKnown",
				terms,
				file,
			})) as KnownSummary,
		exportDraft: async (videoKey, all) => {
			const draft = (await call({
				channel: CHANNEL,
				op: "exportDraft",
				videoKey,
				all,
			})) as WireDraft | null;
			return draft && { ...draft, clips: clipsFromWire(draft.clips) };
		},
		audioClip: async (key) => {
			const wire = (await call({
				channel: CHANNEL,
				op: "audioClip",
				key,
			})) as WireClip | null;
			return wire && clipFromWire(wire);
		},
		markExported: async (wordIds, peekKeys) => {
			await call({ channel: CHANNEL, op: "markExported", wordIds, peekKeys });
		},
		notePeek: async (peek) => {
			await call({ channel: CHANNEL, op: "notePeek", peek });
		},
		peeksOf: async (videoKey) =>
			(await call({ channel: CHANNEL, op: "peeksOf", videoKey })) as PeekRow[],
		setPeekSelected: async (key, selected) => {
			await call({ channel: CHANNEL, op: "setPeekSelected", key, selected });
		},
		addWord: async (row) => {
			await call({ channel: CHANNEL, op: "addWord", row });
		},
		savedWords: async () =>
			(await call({ channel: CHANNEL, op: "savedWords" })) as SavedWord[],
		wordsOf: async (videoKey) =>
			(await call({ channel: CHANNEL, op: "wordsOf", videoKey })) as WordRow[],
		updateWord: async (id, meaning) => {
			await call({ channel: CHANNEL, op: "updateWord", id, meaning });
		},
		refineWord: async (id, from, patch) => {
			await call({ channel: CHANNEL, op: "refineWord", id, from, patch });
		},
		wordReady: async (id) => {
			await call({ channel: CHANNEL, op: "wordReady", id });
		},
		deleteWord: async (id) => {
			await call({ channel: CHANNEL, op: "deleteWord", id });
		},
		recentVideos: async (limit) =>
			(await call({
				channel: CHANNEL,
				op: "recentVideos",
				limit,
			})) as VideoRow[],
		getLookup: async (key) =>
			(await call({
				channel: CHANNEL,
				op: "getLookup",
				key,
			})) as LookupRow | null,
		putLookup: async (row) => {
			await call({ channel: CHANNEL, op: "putLookup", row });
		},
		getExplanation: async (key) =>
			(await call({
				channel: CHANNEL,
				op: "getExplanation",
				key,
			})) as ExplanationRow | null,
		putExplanation: async (row) => {
			await call({ channel: CHANNEL, op: "putExplanation", row });
		},
		lookupWords: async (words, lang) =>
			(await call({
				channel: CHANNEL,
				op: "lookupWords",
				words,
				...(lang && lang !== "en" && { lang }),
			})) as Record<string, DictEntry[]>,
		ensureDict: async (lang) =>
			(await call({ channel: CHANNEL, op: "ensureDict", lang })) as DictState,
		dictState: dictStateOf,
		getVideo: async (key) =>
			(await call({
				channel: CHANNEL,
				op: "getVideo",
				key,
			})) as VideoRow | null,
		usageOf: async (videoKey) =>
			(await call({ channel: CHANNEL, op: "usageOf", videoKey })) as UsageTotal,
		openVideo: async (meta) => {
			await call({ channel: CHANNEL, op: "openVideo", meta });
		},
		renameVideo: async (key, names) =>
			(await call({
				channel: CHANNEL,
				op: "renameVideo",
				key,
				names,
			})) as VideoRow,
		setVideoOffset: async (key, ms) => {
			await call({ channel: CHANNEL, op: "setVideoOffset", key, ms });
		},
		getPractice: async (key) =>
			(await call({
				channel: CHANNEL,
				op: "getPractice",
				key,
			})) as PracticeRow | null,
		patchPractice: async (key, patch) => {
			await call({ channel: CHANNEL, op: "patchPractice", key, patch });
		},
		getTrack: async (key) =>
			(await call({
				channel: CHANNEL,
				op: "getTrack",
				key,
			})) as TrackRecord | null,
		putTrack: async (track) => {
			await call({ channel: CHANNEL, op: "putTrack", track });
		},
		getTranslation: async (key) =>
			(await call({
				channel: CHANNEL,
				op: "getTranslation",
				key,
			})) as TranslationRecord | null,
		putTranslated: async (head, byCue, batch) => {
			await call({ channel: CHANNEL, op: "putTranslated", head, byCue, batch });
		},
		putPrepared: async (head, prep) => {
			await call({ channel: CHANNEL, op: "putPrepared", head, prep });
		},
	};
}
