// Спайк Я0: что player response YouTube знает о языке звука. Чистая логика, без сети.

/** Дорожка субтитров из `captionTracks`. */
export interface YtCaptionTrack {
	languageCode: string;
	kind?: string;
	vssId?: string;
	name?: { simpleText?: string; runs?: { text?: string }[] };
}

/** `audioTrack` формата в `streamingData.adaptiveFormats`. */
export interface YtAudioTrack {
	id: string;
	displayName?: string;
	audioIsDefault?: boolean;
}

export interface YtResponse {
	videoDetails?: { videoId?: string; isLive?: boolean; title?: string };
	captions?: {
		playerCaptionsTracklistRenderer?: { captionTracks?: YtCaptionTrack[] };
	};
	streamingData?: { adaptiveFormats?: { audioTrack?: YtAudioTrack }[] };
}

/** Роль озвучки по суффиксу id: гипотеза спайка, сверяется с `displayName`. */
export type AudioRole = "original" | "dubbed" | "auto-dubbed" | "unknown";

const ROLE_BY_SUFFIX: Record<string, AudioRole> = {
	"4": "original",
	"3": "dubbed",
	"10": "auto-dubbed",
};

export interface AudioSummary {
	id: string;
	lang: string;
	role: AudioRole;
	/** `displayName` говорит «original». */
	namedOriginal: boolean;
	isDefault: boolean;
	displayName: string;
}

export interface YtSummary {
	videoId: string;
	live: boolean;
	human: string[];
	asr: string[];
	audio: AudioSummary[];
	/** Язык звука и откуда он взят; `null` — не узнать. */
	speech: string | null;
	speechBy: "original-audio" | "asr" | null;
	/** Есть ли дорожка от людей на языке звука. */
	humanOnSpeech: boolean;
}

const ALIASES: Record<string, string> = { iw: "he", in: "id", no: "nb" };

/** `de-DE` → `de`, `zh-Hans` → `zh`, `iw` → `he`: базовый код, как в Words. */
export function baseLang(code: string): string {
	const first = code.trim().toLowerCase().split(/[-_.]/)[0] ?? "";
	return ALIASES[first] ?? first;
}

function audioOf(track: YtAudioTrack): AudioSummary {
	const [code = "", suffix = ""] = track.id.split(".");
	const displayName = track.displayName ?? "";
	return {
		id: track.id,
		lang: baseLang(code),
		role: ROLE_BY_SUFFIX[suffix] ?? "unknown",
		namedOriginal: /original/i.test(displayName),
		isDefault: track.audioIsDefault === true,
		displayName,
	};
}

const unique = <T>(items: T[]) => [...new Set(items)];

export function summarizeYoutube(response: YtResponse): YtSummary {
	const tracks =
		response.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
	const human = unique(
		tracks.filter((t) => t.kind !== "asr").map((t) => baseLang(t.languageCode)),
	);
	const asr = unique(
		tracks.filter((t) => t.kind === "asr").map((t) => baseLang(t.languageCode)),
	);
	const seen = new Set<string>();
	const audio: AudioSummary[] = [];
	for (const format of response.streamingData?.adaptiveFormats ?? []) {
		if (!format.audioTrack || seen.has(format.audioTrack.id)) continue;
		seen.add(format.audioTrack.id);
		audio.push(audioOf(format.audioTrack));
	}
	// Оригинал: подписан «original», иначе по суффиксу. Флаг «по умолчанию» идёт за языком зрителя.
	const original =
		audio.find((a) => a.namedOriginal) ??
		audio.find((a) => a.role === "original");
	let speech: string | null = null;
	let speechBy: YtSummary["speechBy"] = null;
	if (audio.length > 1 && original) {
		speech = original.lang;
		speechBy = "original-audio";
	} else if (asr.length === 1) {
		speech = asr[0] ?? null;
		speechBy = "asr";
	}
	return {
		videoId: response.videoDetails?.videoId ?? "",
		live: response.videoDetails?.isLive === true,
		human,
		asr,
		audio,
		speech,
		speechBy,
		humanOnSpeech: speech !== null && human.includes(speech),
	};
}
