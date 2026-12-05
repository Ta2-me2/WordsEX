import { type LangCode, langOfCode } from "../../../core/languages";

// Язык звука YouTube (DECISIONS п. 263, 264): то, что звучит, и при дубляже тоже.

/** `audioTrack` формата в `streamingData.adaptiveFormats`. */
export interface AudioTrackInfo {
	/** `de-DE.4`: язык и роль — `.4` оригинал, `.3` дубляж студии, `.10` автодубляж. */
	id: string;
	displayName?: string;
	audioIsDefault?: boolean;
}

export interface AudioResponse {
	captions?: {
		playerCaptionsTracklistRenderer?: {
			captionTracks?: { languageCode: string; kind?: string }[];
		};
	};
	streamingData?: { adaptiveFormats?: { audioTrack?: AudioTrackInfo }[] };
}

/** Озвучки видео без повторов: каждая приходит несколькими форматами. */
export function audioTracksOf(response: AudioResponse | undefined) {
	const seen = new Map<string, AudioTrackInfo>();
	for (const format of response?.streamingData?.adaptiveFormats ?? []) {
		const track = format.audioTrack;
		if (track?.id && !seen.has(track.id)) seen.set(track.id, track);
	}
	return [...seen.values()];
}

const AUDIO_ID = /^([a-z]{2,3}(?:-[a-z0-9]+)*)\.\d+$/i;

/** Язык озвучки по её id (`de-DE.4` → `de`); не из Words — `null`. */
const langOfAudioId = (id: string) => langOfCode(AUDIO_ID.exec(id)?.[1]);

/**
 * Язык того, что играет, по `getAudioTrack()`. Объект внутренний, поля минифицированы
 * (`{ id: "251;…", Yb: { id: "en-US.10", isAutoDubbed } }`): ищем вложенный `id` вида `xx-YY.N`,
 * иначе — `lang` в base64 после `;` верхнего `id`. До запуска видео там `und` — `null`.
 */
export function playingAudioLang(track: unknown): LangCode | null {
	if (!track || typeof track !== "object") return null;
	const values = Object.values(track as Record<string, unknown>);
	for (const value of values) {
		if (!value || typeof value !== "object") continue;
		const id = (value as { id?: unknown }).id;
		if (typeof id === "string" && AUDIO_ID.test(id)) return langOfAudioId(id);
	}
	const top = (track as { id?: unknown }).id;
	if (typeof top !== "string") return null;
	const encoded = top.slice(top.indexOf(";") + 1);
	if (!encoded || encoded === top) return null;
	try {
		const bytes = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
		// Protobuf: …"lang" 0x12 <длина> "en-US".
		const at = bytes.indexOf("lang\x12");
		if (at < 0) return null;
		const size = bytes.charCodeAt(at + 5);
		return langOfCode(bytes.slice(at + 6, at + 6 + size));
	} catch {
		return null;
	}
}

/** Оригинальная озвучка: «… original» в имени, иначе суффикс `.4`. Одна озвучка — `null`. */
export function originalAudioLang(
	response: AudioResponse | undefined,
): LangCode | null {
	const tracks = audioTracksOf(response);
	if (tracks.length < 2) return null;
	const original =
		tracks.find((t) => /original/i.test(t.displayName ?? "")) ??
		tracks.find((t) => t.id.endsWith(".4"));
	return original ? langOfAudioId(original.id) : null;
}

/**
 * Язык звука: несколько озвучек — та, что играет (`playing`), до запуска — с `audioIsDefault`
 * (её плеер и включит); одна озвучка — язык единственной ASR-дорожки; иначе `null` — не знаем.
 */
export function speechLangOf(
	response: AudioResponse | undefined,
	playing: LangCode | null,
): LangCode | null {
	const tracks = audioTracksOf(response);
	if (tracks.length > 1) {
		if (playing) return playing;
		const byDefault = tracks.find((t) => t.audioIsDefault);
		return byDefault ? langOfAudioId(byDefault.id) : null;
	}
	const captions =
		response?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
	// `en` и `en-US` — один язык.
	const asr = new Set(
		captions
			.filter((t) => t.kind === "asr")
			.map((t) => t.languageCode.toLowerCase().split("-")[0]),
	);
	if (asr.size !== 1) return null;
	return langOfCode([...asr][0]);
}
