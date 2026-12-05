import { isLangCode, type LangCode } from "../../core/languages";

// Язык видео, выбранный в панели «Серия» (F17, этап Я2a): сильнее языка звука и запоминается для
// видео по `videoKey`. «Авто» — записи нет. Хранится в `storage.local`; без `#imports`, чтобы
// модуль брали тесты.

export const VIDEO_LANGS_KEY = "words-ex:video-langs";
/** Сколько выборов храним: лишние — самые старые. */
export const VIDEO_LANGS_MAX = 300;

export interface VideoLang {
	lang: LangCode;
	/** Когда выбран, мс. */
	at: number;
}

export type VideoLangs = Record<string, VideoLang>;

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

/** Выборы из настройки: мусорные записи отброшены. */
export function videoLangsOf(v: unknown): VideoLangs {
	if (!isRecord(v)) return {};
	const out: VideoLangs = {};
	for (const [key, entry] of Object.entries(v))
		if (isRecord(entry) && isLangCode(entry.lang))
			out[key] = {
				lang: entry.lang,
				at: typeof entry.at === "number" ? entry.at : 0,
			};
	return out;
}

/** Выбор языка для видео; `null` — «Авто». */
export const chosenLang = (
	all: VideoLangs,
	videoKey: string,
): LangCode | null => all[videoKey]?.lang ?? null;

/** Новый объект выборов: `null` удаляет запись, лишние старые — тоже. Исходный не меняется. */
export function putVideoLang(
	all: VideoLangs,
	videoKey: string,
	lang: LangCode | null,
	at: number,
): VideoLangs {
	const next = { ...all };
	if (lang === null) delete next[videoKey];
	else next[videoKey] = { lang, at };
	const keys = Object.keys(next);
	if (keys.length > VIDEO_LANGS_MAX) {
		const oldest = keys
			.sort((a, b) => (next[a]?.at ?? 0) - (next[b]?.at ?? 0))
			.slice(0, keys.length - VIDEO_LANGS_MAX);
		for (const old of oldest) delete next[old];
	}
	return next;
}

interface Area {
	get(key: string): Promise<Record<string, unknown>>;
	set(values: Record<string, unknown>): Promise<void>;
}

/** Выборы в `storage.local` (или подделке в тестах). */
export function createVideoLangStore(area: Area, now: () => number = Date.now) {
	const readAll = async () =>
		videoLangsOf((await area.get(VIDEO_LANGS_KEY))[VIDEO_LANGS_KEY]);
	return {
		async get(videoKey: string): Promise<LangCode | null> {
			return chosenLang(await readAll(), videoKey);
		},
		async set(videoKey: string, lang: LangCode | null): Promise<void> {
			const next = putVideoLang(await readAll(), videoKey, lang, now());
			await area.set({ [VIDEO_LANGS_KEY]: next });
		},
	};
}
