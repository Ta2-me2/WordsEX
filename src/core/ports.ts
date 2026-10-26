import type { Cue } from "./cues";
import type { TrackRecord, VideoMeta } from "./video";

/** Субтитры видео с ключами: по ним дальше живут переводы, слова и дневник. */
export interface Track {
	videoKey: string;
	trackKey: string;
	cues: Cue[];
}

// Ядро не знает о сайте: источник субтитров и управление плеером стоят за интерфейсами.
export interface SubtitleSource {
	/** Дорожка нового видео; `null` — подходящих субтитров нет. */
	onTrack(cb: (track: Track | null, videoId: string) => void): void;
	/** Смена видео: сбросить состояние до прихода новой дорожки. */
	onReset(cb: () => void): void;
	/** Вкл/выкл (F2): выключенный источник не трогает сайт; включённый сразу присылает дорожку. */
	setActive(on: boolean): void;
}

export interface PlayerControl {
	currentMs(): number;
	seek(ms: number): void;
	play(): void;
	pause(): void;
	/** Каждый кадр видео, пока оно играет или на паузе. */
	onFrame(cb: (mediaMs: number) => void): void;
	/** play или перемотка, сделанные не расширением. */
	onExternal(cb: () => void): void;
}

export interface PlayerChrome {
	/** Держит кнопку в панели плеера: панель перерисовалась — кнопка возвращается. */
	placeButton(button: HTMLButtonElement): void;
}

/** Хранилище видео и дорожек (SPEC §5). БД живёт в фоне, контент-скрипт ходит к ней сообщениями. */
export interface VideoStore {
	/** Открыли видео: запись создаётся или дополняется, `lastOpenedAt` — сейчас. */
	openVideo(meta: VideoMeta): Promise<void>;
	getTrack(key: string): Promise<TrackRecord | null>;
	putTrack(track: TrackRecord): Promise<void>;
}
