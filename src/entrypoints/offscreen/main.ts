import { browser } from "#imports";
import { encodeClip } from "../../adapters/audio/encode";
import {
	downmix,
	levels,
	PcmCollector,
	toBase64,
} from "../../adapters/audio/pcm";
import { serveRing } from "../../adapters/audio/ring-offscreen";
import {
	type RecordResult,
	SPIKE_CHANNEL,
	type SpikeRequest,
} from "../../adapters/audio/spike";

// Offscreen-документ (F8): звук вкладки или тон → AudioWorklet → PCM → клип.

type Record = Extract<SpikeRequest, { op: "record" }>;

async function record(req: Record): Promise<RecordResult> {
	const ctx = new AudioContext();
	const cleanup: (() => void)[] = [];
	try {
		await ctx.resume();
		if (ctx.state !== "running")
			return { ok: false, error: `AudioContext: ${ctx.state}` };
		let source: AudioNode;
		if (req.source === "tab") {
			const stream = await navigator.mediaDevices.getUserMedia({
				audio: {
					mandatory: {
						chromeMediaSource: "tab",
						chromeMediaSourceId: req.streamId,
					},
				},
			} as unknown as MediaStreamConstraints);
			cleanup.push(() => {
				for (const track of stream.getTracks()) track.stop();
			});
			source = ctx.createMediaStreamSource(stream);
			// Захват глушит вкладку: возвращаем звук в динамики.
			source.connect(ctx.destination);
		} else {
			const osc = ctx.createOscillator();
			osc.frequency.value = 440;
			const gain = ctx.createGain();
			gain.gain.value = 0.5;
			osc.connect(gain);
			osc.start();
			cleanup.push(() => osc.stop());
			source = gain;
		}
		cleanup.push(() => source.disconnect());
		await ctx.audioWorklet.addModule(browser.runtime.getURL("/pcm-worklet.js"));
		const node = new AudioWorkletNode(ctx, "words-ex-pcm", {
			numberOfInputs: 1,
			numberOfOutputs: 1,
		});
		cleanup.push(() => node.disconnect());
		source.connect(node);
		node.connect(ctx.destination);

		const collector = new PcmCollector(
			Math.round(req.seconds * ctx.sampleRate),
		);
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(
				() => reject(new Error("нет данных от ворклета")),
				(req.seconds + 5) * 1000,
			);
			node.port.onmessage = (e: MessageEvent<Float32Array[]>) => {
				collector.push(downmix(e.data));
				if (collector.full) {
					clearTimeout(timer);
					resolve();
				}
			};
		});
		const pcm = collector.take();
		const { peak, rms } = levels(pcm);
		const encoded = await encodeClip(pcm, ctx.sampleRate, req.wav);
		return {
			ok: true,
			sampleRate: ctx.sampleRate,
			seconds: encoded.clip.seconds,
			peak,
			rms,
			aacSupported: encoded.aacSupported,
			codec: encoded.clip.ext,
			encodeMs: encoded.encodeMs,
			bytes: encoded.clip.bytes.length,
			clip: toBase64(encoded.clip.bytes),
		};
	} catch (error) {
		return { ok: false, error: String(error) };
	} finally {
		for (const run of cleanup) run();
		await ctx.close().catch(() => undefined);
	}
}

browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
	const req = msg as SpikeRequest | undefined;
	if (req?.channel !== SPIKE_CHANNEL || req.op !== "record") return;
	void record(req).then(sendResponse);
	return true;
});

serveRing();
