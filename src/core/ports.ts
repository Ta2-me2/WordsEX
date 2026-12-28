import type { ReadonlySignal } from "@preact/signals";
import type { AsrWord } from "./asr";
import type { Cue } from "./cues";
import type { DictState } from "./dict-state";
import type { DictEntry } from "./dictionary";
import type { ExportPack, WordsFile } from "./export";
import type { KnownPack } from "./known";
import type { LangCode, LangPair } from "./languages";
import type { RemoveItem } from "./outbox";
import type {
	BatchContext,
	BatchMark,
	BatchOutcome,
	ChatRequest,
	CueTranslation,
	Prep,
	SceneRequest,
	TranslationHead,
	TranslationRecord,
	TranslatorInfo,
} from "./translation";
import type { TrackRecord, VideoMeta } from "./video";

/** Субтитры видео с ключами: по ним дальше живут переводы, слова и дневник. */
export interface Track {
	videoKey: string;
	trackKey: string;
	cues: Cue[];
	/** Поток слов автосубтитров: id фраз — диапазоны его индексов. */
	words?: AsrWord[];
}

/** Почему дорожки нет: её нет на сайте или она есть, но не скачалась. */
export type MissingTrack = "none" | "broken";

// Ядро не знает о сайте: источник субтитров и управление плеером стоят за интерфейсами.
export interface SubtitleSource {
	/** Дорожка нового видео; `null` — субтитров нет (`missing` — почему, по умолчанию `"none"`). */
	onTrack(
		cb: (track: Track | null, videoId: string, missing?: MissingTrack) => void,
	): void;
	/** Смена видео: сбросить состояние до прихода новой дорожки. */
	onReset(cb: () => void): void;
	/** Вкл/выкл (F2): выключенный источник не трогает сайт; включённый сразу присылает дорожку. */
	setActive(on: boolean): void;
}

export interface PlayerControl {
	currentMs(): number;
	/** Стоит ли видео: правый Shift ставит паузу или продолжает. */
	paused(): boolean;
	seek(ms: number): void;
	/** Длина видео; нет или не число — неизвестна (прямой эфир). */
	durationMs?(): number;
	play(): void;
	pause(): void;
	/** Каждый кадр видео, пока оно играет или на паузе. */
	onFrame(cb: (mediaMs: number) => void): void;
	/** play или перемотка, сделанные не расширением. */
	onExternal(cb: () => void): void;
	/** Реклама на сайте (F1): `true` — идёт, `false` — кончилась. Сразу при подписке — текущее. */
	onAd?(cb: (ad: boolean) => void): void;
	/** Скорость сейчас. */
	rate?(): number;
	/** 0,7× у Practice (F16): высота тона сохраняется. */
	setRate?(rate: number): void;
}

export interface PlayerChrome {
	/** Держит кнопку в панели плеера: панель перерисовалась — кнопка возвращается. */
	placeButton(button: HTMLButtonElement): void;
	/**
	 * Панель управления плеера: сколько пикселей она занимает над низом плеера, 0 — скрыта.
	 * Субтитры поднимаются над ней, чтобы не закрывать ползунок и кнопки. Сразу и при каждой смене.
	 */
	onControls(cb: (inset: number) => void): void;
	/**
	 * Место кнопок сайта в правом нижнем углу (27j): сколько пикселей над низом плеера они
	 * занимают, в том числе скрытые на миг панели. Плашки Words EX встают над ними.
	 */
	onAskSpace?(cb: (px: number) => void): void;
	/**
	 * Сдвиг значка записи вниз от середины плеера (Л6c): под боковой кнопкой сайта — 48 px, иначе 0.
	 * Сразу и при каждой смене.
	 */
	onChipShift?(cb: (px: number) => void): void;
}

/** Хранилище видео и дорожек (SPEC §5). БД живёт в фоне, контент-скрипт ходит к ней сообщениями. */
export interface VideoStore {
	/** Открыли видео: запись создаётся или дополняется, `lastOpenedAt` — сейчас. */
	openVideo(meta: VideoMeta): Promise<void>;
	getTrack(key: string): Promise<TrackRecord | null>;
	putTrack(track: TrackRecord): Promise<void>;
}

/** Сдвиг субтитров в записи видео (Л6, DECISIONS п. 232): по нему экспорт и пакеты Words берут время видео. */
export interface VideoOffsetStore {
	setVideoOffset(key: string, ms: number): Promise<void>;
}

/** Чистка OCR-ошибок английской дорожки (F1, DECISIONS п. 209): словарь живёт в фоне. */
export interface CueFixer {
	fixOcr(cues: readonly Cue[]): Promise<Cue[]>;
}

/** Переводчик (F14). Где он живёт — в документе или в фоне, — ядро не знает. */
export interface Translator {
	readonly info: TranslatorInfo;
	/**
	 * Подготовка по всей дорожке: глоссарий, пол персонажей, синопсис. Есть только у LLM.
	 * `videoKey` — чья дорожка: по нему фон пишет токены в `usage`.
	 */
	prepare?(
		cues: readonly Cue[],
		signal?: AbortSignal,
		scope?: { videoKey?: string },
	): Promise<Prep>;
	/**
	 * Перевод пачки фраз. Фразы, которые модель не перевела, — в `failed` с причиной; фразы без
	 * ответа и без причины ядро считает невалидным ответом. Контекст переводчик может не брать.
	 * Ошибка запроса (лимит, сеть, ключ) — исключение с полями `ProviderFailure` (`core/retry.ts`).
	 */
	translateBatch(
		cues: readonly Cue[],
		signal?: AbortSignal,
		context?: BatchContext,
	): Promise<BatchOutcome>;
	/** Значение `req.term` в этой реплике (F5, слой 2): коротко, на языке значений. Есть только у LLM. */
	lookup?(req: SceneRequest, signal?: AbortSignal): Promise<LookupAnswer>;
	/** Объяснение реплики на языке значений (F13); текст идёт потоком в `onText`, итог — весь текст. */
	explain?(
		req: SceneRequest,
		signal?: AbortSignal,
		onText?: (delta: string) => void,
	): Promise<string>;
	/** Ответ на вопрос ученика о реплике (27d), потоком, как объяснение. */
	chat?(
		req: ChatRequest,
		signal?: AbortSignal,
		onText?: (delta: string) => void,
	): Promise<string>;
}

/**
 * Состояние встроенного переводчика: языковой пакет скачивается только по жесту (F14).
 * `unavailable` — переводчика в браузере нет; `unsupported` — переводчик есть, а пару он
 * не переводит (грузинский, казахский; Я3).
 */
export type PackAvailability =
	| "unavailable"
	| "unsupported"
	| "downloadable"
	| "downloading"
	| "available";

/** Переводчик без ключа с языковыми пакетами на устройстве (Chrome Translator API), по паре (Я3). */
export interface TranslatorPack {
	availability(pair: LangPair): Promise<PackAvailability>;
	/** Скачать пакет. Звать синхронно из обработчика клика: без жеста Chrome не качает. Прогресс — 0…1. */
	install(
		pair: LangPair,
		onProgress: (loaded: number) => void,
	): Promise<Translator>;
	/** Переводчик со скачанным пакетом. */
	open(pair: LangPair): Promise<Translator>;
	/** Сколько МБ докачать для пары: пакеты «язык ↔ английский», пара без английского — два. */
	downloadMb?(pair: LangPair): Promise<number>;
}

/** Кэш переводов (SPEC §5, `translations`). Пачки сливаются в одну запись в фоне. */
export interface TranslationStore {
	getTranslation(key: string): Promise<TranslationRecord | null>;
	putTranslated(
		head: TranslationHead,
		byCue: Record<string, CueTranslation>,
		batch: BatchMark,
	): Promise<void>;
	/** Подготовка ложится в ту же запись, переводы не трогает. */
	putPrepared(head: TranslationHead, prep: Prep): Promise<void>;
}

/** Офлайн-словарь (F5): статьи для слов реплики одним запросом. Словарь живёт в IndexedDB фона. */
/** Ответ LLM на сохранённое слово: начальная форма и её значение в этой реплике. */
export interface LookupAnswer {
	lemma: string;
	meaning: string;
}

export interface WordLookup {
	/**
	 * Слово как в реплике → статьи; неизвестное — `[]`. `lang` — язык дорожки (Я6): словарь этого
	 * языка, пока он не загружен — `{}` сразу; нет или `en` — английский.
	 */
	lookupWords(
		words: string[],
		lang?: LangCode,
	): Promise<Record<string, DictEntry[]>>;
	/** Загрузить словарь языка, если его ещё нет (Я6): ответ сразу, прогресс — в `dictState`. */
	ensureDict?(lang: LangCode): Promise<DictState>;
	/** Состояние словаря языка; нет записи — `undefined`. */
	dictState?(lang: LangCode): ReadonlySignal<DictState | undefined>;
}

/** Приёмник слов (F9): куда уходит серия. Ядро не знает о формате файла. */
export interface WordsSink {
	write(pack: ExportPack): WordsFile;
}

export type BridgeResult<T> =
	| { ok: true; value: T }
	| { ok: false; code: string; error: string };

export interface BridgeHello {
	bridge: string;
	words: string;
	libraryID: string;
	changedAt: string;
	/** Что умеет Words (Мост 2.0): `"ai"`, `"keys"` и т. п. Words 1.x поля не шлёт. */
	features?: string[];
	/** Время последней правки ключа API в Words; только с `"keys-get"` (М9). */
	keysChangedAt?: number;
}

/** Страница `snapshot` (BRIDGE.md «`snapshot`: стадия и страницы»): `next` — пока записи остались. */
export type SnapshotPage = KnownPack & { changedAt: string; next?: string };

/** Мост к Words (docs/BRIDGE.md): чтение известных слов. Ошибки — значением, не исключением. */
export interface WordsBridge {
	hello(): Promise<BridgeResult<BridgeHello>>;
	/** Без `cursor` — первая страница; Words 1.x страниц не знает и отдаёт всё без `next`. */
	snapshot(cursor?: string): Promise<BridgeResult<SnapshotPage>>;
}

/** Запись в Words через мост (docs/BRIDGE.md): `push` и `remove`. Ошибки — значением. */
export interface WordsOutbound {
	push(
		name: string,
		bytes: Uint8Array,
	): Promise<BridgeResult<{ queued: string }>>;
	remove(items: RemoveItem[]): Promise<BridgeResult<{ queued: string }>>;
}
