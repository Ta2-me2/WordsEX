const FRAME_FALLBACK_MS = 16;

/** Каждый кадр видео (`requestVideoFrameCallback`, запасной путь — таймер): время в мс. */
export function onVideoFrame(
	video: HTMLVideoElement,
	cb: (mediaMs: number) => void,
) {
	const tick = (_now?: number, meta?: { mediaTime: number }) => {
		cb(meta ? meta.mediaTime * 1000 : video.currentTime * 1000);
		schedule();
	};
	const schedule = () => {
		if ("requestVideoFrameCallback" in video)
			video.requestVideoFrameCallback(tick);
		else setTimeout(tick, FRAME_FALLBACK_MS);
	};
	schedule();
}
