import type { Cue } from "./cues";

// Ядро не знает о сайте: источник субтитров и управление плеером стоят за интерфейсами.
export interface SubtitleSource {
	/** Дорожка нового видео; `null` — подходящих субтитров нет. */
	onTrack(cb: (cues: Cue[] | null, videoId: string) => void): void;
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
