import { describe, expect, it } from "vitest";
import { onVideoFrame } from "../../src/adapters/platforms/frames";

type FrameCb = (now: number, meta: { mediaTime: number }) => void;

// Видео-заглушка: кадр отдаём вручную, `seeked` — тоже.
function fakeVideo(paused: boolean, currentTime: number) {
	let frame: FrameCb | null = null;
	const seeked: (() => void)[] = [];
	const video = {
		paused,
		currentTime,
		requestVideoFrameCallback(cb: FrameCb) {
			frame = cb;
		},
		addEventListener(type: string, cb: () => void) {
			if (type === "seeked") seeked.push(cb);
		},
	};
	return {
		video: video as unknown as HTMLVideoElement,
		frame: (mediaTime: number) => frame?.(0, { mediaTime }),
		seeked: () => {
			for (const cb of seeked) cb();
		},
	};
}

describe("onVideoFrame", () => {
	it("играет — время кадра", () => {
		const v = fakeVideo(false, 10.5);
		const times: number[] = [];
		onVideoFrame(v.video, (ms) => times.push(ms));
		v.frame(10.48);
		expect(times).toEqual([10480]);
	});

	it("на паузе после перемотки — currentTime, а не начало показанного кадра", () => {
		const v = fakeVideo(true, 27.402);
		const times: number[] = [];
		onVideoFrame(v.video, (ms) => times.push(Math.round(ms)));
		v.seeked();
		v.frame(27.36);
		expect(times).toEqual([27402, 27402]);
	});
});
