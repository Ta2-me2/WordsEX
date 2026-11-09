import { browser } from "#imports";
import {
	AUDIO_CHANNEL,
	type CollectRequest,
	RING_S,
	type RingOpenResult,
} from "./collect";
import { downmix, PcmRing } from "./pcm";
import { closeRing, cutRing, type RingHeld } from "./ring-core";

// Offscreen (F8, этап 22): кольцо PCM на 30 с — звук вкладки или тон → ворклет → кольцо.

type Open = Extract<CollectRequest, { op: "ring-open" }>;

let held: RingHeld | null = null;

async function close() {
	const current = held;
	held = null;
	await closeRing(current);
}

async function open(req: Open): Promise<RingOpenResult> {
	await close();
	const ctx = new AudioContext();
	const cleanup: (() => void)[] = [];
	const fail = async (error: unknown): Promise<RingOpenResult> => {
		for (const run of cleanup) run();
		await ctx.close().catch(() => undefined);
		return { ok: false, error: String(error) };
	};
	try {
		await ctx.resume();
		if (ctx.state !== "running")
			return await fail(`AudioContext: ${ctx.state}`);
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
			for (const track of stream.getAudioTracks())
				track.addEventListener("ended", () => {
					void close().then(() =>
						browser.runtime
							.sendMessage({
								channel: AUDIO_CHANNEL,
								op: "ring-ended",
							} satisfies CollectRequest)
							.catch(() => undefined),
					);
				});
			source = ctx.createMediaStreamSource(stream);
			// Захват глушит вкладку на время сбора: звук в динамики не возвращаем (F8).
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
		const node = new AudioWorkletNode(ctx, "words-ex-pcm-ring", {
			numberOfInputs: 1,
			numberOfOutputs: 1,
		});
		cleanup.push(() => node.disconnect());
		source.connect(node);
		node.connect(ctx.destination);
		const ring = new PcmRing(Math.round(RING_S * ctx.sampleRate));
		node.port.onmessage = (
			e: MessageEvent<{ frame: number; channels: Float32Array[] }>,
		) => ring.write(e.data.frame, downmix(e.data.channels));
		held = { ctx, ring, cleanup };
		return { ok: true, sampleRate: ctx.sampleRate };
	} catch (error) {
		return await fail(error);
	}
}

export function serveRing() {
	browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
		const req = msg as CollectRequest | undefined;
		if (req?.channel !== AUDIO_CHANNEL) return;
		if (req.op === "ring-open") void open(req).then(sendResponse);
		else if (req.op === "ring-close")
			void close().then(() => sendResponse({ ok: true }));
		else if (req.op === "ring-cut") void cutRing(held, req).then(sendResponse);
		else return;
		return true;
	});
}
