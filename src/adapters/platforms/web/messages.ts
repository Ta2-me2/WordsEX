import type { Key } from "../../../core/keys";
import type { PackAvailability } from "../../../core/ports";
import type { VideoInfo } from "./detect";
import type { TrackRow } from "./tracks";

// Сообщения «любых сайтов» (этап Л3): панель, кадры и фон. Без `#imports`, чтобы типы и ключи
// импортировали и контент-скрипт, и панель, и тесты.

export const WEB = "words-ex:web";
/** Файл контент-скрипта `web` (`registration: "runtime"`, без `matches`). */
export const WEB_SCRIPT = "/content-scripts/web.js";
/** `id` динамической регистрации скрипта для включённых сайтов. */
export const WEB_SCRIPT_ID = "words-ex-web";
/** Включённые сайты: массив хостов верхних страниц в `storage.local`. */
export const SITES_KEY = "words-ex:web-sites";
/** Состояние вкладки в `storage.session`: главное видео по кадрам. */
export const webTabKey = (tabId: number) => `words-ex:web:${tabId}`;
/** Дорожки, выбор и сдвиг главного кадра для панели «Серия» (Л5), в `storage.session`. */
export const webPanelKey = (tabId: number) => `words-ex:web-panel:${tabId}`;

/** Ответ фона кадру: кто он, на какой странице и включён ли сайт. */
export interface Hello {
	frameId: number;
	/** Хост верхней страницы вкладки. */
	site: string;
	/** Адрес верхней страницы. */
	pageUrl: string;
	/** Заголовок вкладки: кадр плеера на чужом домене своего заголовка не видит. */
	title: string;
	enabled: boolean;
}

/** Скачанный файл: текст уже декодирован (BOM, UTF-16, windows-1251). */
export interface FetchText {
	ok: boolean;
	status: number;
	text: string;
	error?: string;
}

export type EnableAnswer =
	| { ok: true; host: string }
	| { ok: false; error: "not-web" | "youtube-netflix" | string };

export type WebMessage = {
	channel: typeof WEB;
} & ( // панель → фон
	| { op: "enable"; tabId: number }
	// кадр → фон; ответ Hello
	| { op: "hello" }
	// кадр → фон: вставить скрипт во все кадры вкладки
	| { op: "inject" }
	// кадр → фон; ответ { mainFrameId }
	| { op: "video"; video: VideoInfo | null }
	// фон → все кадры вкладки
	| { op: "main-frame"; frameId: number | null }
	// фон → кадр: жив ли ещё (ответ true); не ответил — кадра нет, его видео забываем
	| { op: "ping" }
	// кадр → фон; ответ FetchText
	| { op: "fetch"; url: string }
	// кадр → фон → главный кадр (Л4b): клавиша, нажатая не в главном кадре
	| { op: "key"; key: Key }
	// кадр → фон → верхняя страница (Л4c): переводчик Chrome верхней страницы
	| {
			op: "pack";
			call: "availability" | "open" | "install" | "translate";
			/** Только у `translate`: строки по одной, без `\n`. */
			lines?: string[];
			/** Ставит фон: кадр, приславший запрос (ему — ход скачивания). */
			requester?: number;
	  }
	// верхняя страница → фон → кадр-заказчик: ход скачивания пакета 0…1
	| { op: "pack-progress"; to: number; loaded: number }
	// панель → фон → главный кадр (Л5): выбор дорожки, файл, сдвиг; ответ PanelAnswer
	| { op: "panel"; tabId: number; body: PanelCall }
	// главный кадр → фон → `storage.session` (Л5): что показать в панели; `null` — нечего
	| { op: "panel-state"; state: WebPanelState | null }
);

/** Просьба панели к главному кадру (Л5). */
export type PanelCall =
	| { call: "pick"; hash: string | null }
	| { call: "file"; name: string; text: string }
	| { call: "clear-file" }
	/** Сдвиг целиком, мс, а не прибавка. */
	| { call: "offset"; ms: number }
	/** Реплики вокруг текущего места для «эта реплика звучит сейчас». */
	| { call: "near" }
	| { call: "align"; cueId: string };

export interface NearCue {
	id: string;
	text: string;
	startMs: number;
	now: boolean;
}

export type PanelAnswer =
	| { ok: true; cues?: number; near?: NearCue[] }
	| { ok: false; error: string };

/** Предел размера файла субтитров: больше — не субтитры. */
export const MAX_SUBTITLE_BYTES = 5 * 1024 * 1024;

/** Ответ верхней страницы на `pack` (Л4c). */
export type PackAnswer =
	| { ok: true; availability?: PackAvailability; lines?: string[] }
	| { ok: false; error: string };

/** Что видно в панели «Серия» о дорожках видео на сайте (Л5): кадр шлёт фону, фон — в `storage.session`. */
export interface WebPanelState {
	/** Пойманные дорожки этого видео. */
	tracks: TrackRow[];
	/** Откуда дорожка: автовыбор, выбранная в панели или свой файл. */
	mode: "auto" | "pick" | "file";
	/** Хеш показанной дорожки; ничего не показано — `null`. */
	current: string | null;
	file: { name: string; cues: number } | null;
	offsetMs: number;
	/** Длина видео известна: выбор, файл и сдвиг можно запомнить. */
	ready: boolean;
}
