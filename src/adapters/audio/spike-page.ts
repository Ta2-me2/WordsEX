import { browser } from "#imports";
import { levels } from "./pcm";
import { type RecordResult, SPIKE_CHANNEL, type SpikeRequest } from "./spike";

// Спайк звука, страница (этап 21): жесты на кнопке Words EX в плеере.

/** `getDisplayMedia` с `preferCurrentTab`: даёт ли он жест и звук. Клип не кодируется. */
async function measureDisplay(seconds = 4): Promise<RecordResult> {
	try {
		const stream = await navigator.mediaDevices.getDisplayMedia({
			video: true,
			audio: true,
			preferCurrentTab: true,
		} as DisplayMediaStreamOptions);
		if (!stream.getAudioTracks().length) {
			for (const track of stream.getTracks()) track.stop();
			return {
				ok: false,
				error: "нет звуковой дорожки: не включено «Поделиться звуком вкладки»?",
			};
		}
		const ctx = new AudioContext();
		const analyser = ctx.createAnalyser();
		analyser.fftSize = 2048;
		ctx.createMediaStreamSource(stream).connect(analyser);
		const data = new Float32Array(analyser.fftSize);
		let peak = 0;
		let rmsSum = 0;
		let count = 0;
		const end = Date.now() + seconds * 1000;
		while (Date.now() < end) {
			await new Promise((resolve) => setTimeout(resolve, 100));
			analyser.getFloatTimeDomainData(data);
			const now = levels(data);
			peak = Math.max(peak, now.peak);
			rmsSum += now.rms;
			count++;
		}
		for (const track of stream.getTracks()) track.stop();
		const sampleRate = ctx.sampleRate;
		await ctx.close();
		return {
			ok: true,
			sampleRate,
			seconds,
			peak,
			rms: count ? rmsSum / count : 0,
		};
	} catch (error) {
		return { ok: false, error: String(error) };
	}
}

const send = (req: SpikeRequest) =>
	browser.runtime.sendMessage(req).catch(() => undefined);

/** Alt+клик — захват вкладки через фон, Alt+Shift+клик — `getDisplayMedia`. Режим не меняется. */
export function attachSpikeGestures(button: HTMLButtonElement) {
	button.addEventListener(
		"click",
		(event) => {
			if (!event.altKey) return;
			event.stopImmediatePropagation();
			event.preventDefault();
			if (!event.shiftKey) {
				void send({
					channel: SPIKE_CHANNEL,
					op: "capture",
					gesture: "player",
					source: "tab",
				});
				return;
			}
			const at = Date.now();
			void measureDisplay().then((result) =>
				send({
					channel: SPIKE_CHANNEL,
					op: "report",
					run: { at, gesture: "display", source: "display", ...result },
				}),
			);
		},
		{ capture: true },
	);
}
