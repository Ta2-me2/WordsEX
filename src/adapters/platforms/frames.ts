const FRAME_FALLBACK_MS = 16;

/**
 * Каждый кадр видео (`requestVideoFrameCallback`, запасной путь — таймер): время в мс.
 * На паузе кадров нет — перемотка на паузе (`seeked`) тоже даёт кадр: по ней встаёт подсветка слов.
 * На паузе время — `currentTime`, а не `mediaTime` кадра: кадр, показанный после перемотки на
 * начало фразы, начинается чуть раньше цели, и по нему → оставлял на экране прошлую фразу
 * (живая проверка 16, 30.10.2026).
 */
export function onVideoFrame(
	video: HTMLVideoElement,
	cb: (mediaMs: number) => void,
) {
	const tick = (_now?: number, meta?: { mediaTime: number }) => {
		cb(
			meta && !video.paused ? meta.mediaTime * 1000 : video.currentTime * 1000,
		);
		schedule();
	};
	const schedule = () => {
		if ("requestVideoFrameCallback" in video)
			video.requestVideoFrameCallback(tick);
		else setTimeout(tick, FRAME_FALLBACK_MS);
	};
	schedule();
	video.addEventListener("seeked", () => {
		if (video.paused) cb(video.currentTime * 1000);
	});
}
