import {
	AudioSample,
	AudioSampleSource,
	BufferTarget,
	canEncodeAudio,
	Mp4OutputFormat,
	Output,
} from "mediabunny";
import type { ExportClip } from "../../core/export";
import { resample, WAV_RATE, wavBytes } from "./pcm";

// Клип для Words (F8): m4a (AAC) через WebCodecs и Mediabunny, запасной путь — WAV. Только в
// документе: нужен WebCodecs.

const BITRATE = 96_000;

export interface EncodedClip {
	clip: ExportClip;
	aacSupported: boolean;
	encodeMs: number;
}

export async function encodeClip(
	pcm: Float32Array,
	sampleRate: number,
	forceWav: boolean,
): Promise<EncodedClip> {
	const started = performance.now();
	const seconds = pcm.length / sampleRate;
	const aacSupported = await canEncodeAudio("aac", {
		numberOfChannels: 1,
		sampleRate,
		bitrate: BITRATE,
	});
	if (!aacSupported || forceWav) {
		const bytes = wavBytes(resample(pcm, sampleRate, WAV_RATE), WAV_RATE);
		return {
			clip: { bytes, ext: "wav", seconds },
			aacSupported,
			encodeMs: performance.now() - started,
		};
	}
	const output = new Output({
		format: new Mp4OutputFormat(),
		target: new BufferTarget(),
	});
	const source = new AudioSampleSource({ codec: "aac", bitrate: BITRATE });
	output.addAudioTrack(source);
	await output.start();
	const sample = new AudioSample({
		data: pcm,
		format: "f32",
		numberOfChannels: 1,
		sampleRate,
		timestamp: 0,
	});
	await source.add(sample);
	sample.close();
	await output.finalize();
	const buffer = output.target.buffer;
	if (!buffer) throw new Error("Mediabunny не отдал файл");
	return {
		clip: { bytes: new Uint8Array(buffer), ext: "m4a", seconds },
		aacSupported,
		encodeMs: performance.now() - started,
	};
}
