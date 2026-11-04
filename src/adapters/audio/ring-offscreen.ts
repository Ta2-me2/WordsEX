import { browser } from "#imports";
import { encodeClip } from "./encode";
import { downmix, epochToFrame, levels, PcmRing, toBase64 } from "./pcm";
import {
	PROTO_CHANNEL,
	type ProtoRequest,
	RING_S,
	type RingOpenResult,
} from "./proto";
import type { RecordResult } from "./spike";

// Offscreen (F8, этап 22): кольцо PCM на 30 с — звук вкладки или тон → ворклет → кольцо.

type Open = Extract<ProtoRequest, { op: "ring-open" }>;
type Cut = Extract<ProtoRequest, { op: "ring-cut" }>;

interface Held {
	ctx: AudioContext;
	ring: PcmRing;
	cleanup: (() => void)[];
}

let held: Held | null = null;

const epochNow = () => performance.timeOrigin + performance.now();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function close() {
	const current = held;
	held = null;
	if (!current) return;
	for (const run of current.cleanup) run();
	await current.ctx.close().catch(() => undefined);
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
								channel: PROTO_CHANNEL,
								op: "ring-ended",
							} satisfies ProtoRequest)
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

async function cut(req: Cut): Promise<RecordResult> {
	const current = held;
	if (!current) return { ok: false, error: "кольцо не открыто" };
	try {
		const { ctx, ring } = current;
		const anchor = { ctxS: ctx.currentTime, epochMs: epochNow() };
		const from = epochToFrame(
			anchor,
			req.fromEpoch,
			ctx.sampleRate,
			req.shiftMs,
		);
		const to = epochToFrame(anchor, req.toEpoch, ctx.sampleRate, req.shiftMs);
		// Конец клипа может быть в ближайшем будущем: ворклет присылает кванты с задержкой.
		const deadline = Date.now() + 2000;
		while (ring.end < to && Date.now() < deadline) await sleep(50);
		const pcm = ring.read(from, to);
		if (!pcm)
			return {
				ok: false,
				error:
					from < ring.start ? "вышло из буфера" : "нет звука до конца фразы",
			};
		const { peak, rms } = levels(pcm);
		const encoded = await encodeClip(pcm, ctx.sampleRate, false);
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
	}
}

export function serveRing() {
	browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
		const req = msg as ProtoRequest | undefined;
		if (req?.channel !== PROTO_CHANNEL) return;
		if (req.op === "ring-open") void open(req).then(sendResponse);
		else if (req.op === "ring-close")
			void close().then(() => sendResponse({ ok: true }));
		else if (req.op === "ring-cut") void cut(req).then(sendResponse);
		else return;
		return true;
	});
}
