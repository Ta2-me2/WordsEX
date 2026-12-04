import { browser } from "#imports";
import type { WordRow } from "../../core/collection";
import type { ExportClip, ExportPack, ExportPhrase } from "../../core/export";
import { type KnownPack, knownTerms } from "../../core/known";
import type { VideoMeta } from "../../core/video";
import { WAV_RATE, wavBytes } from "../audio/pcm";
import {
	BRIDGE_HOST,
	type BridgeOp,
	type BridgeReply,
	bytesToBase64,
	callBridge,
	portTransport,
	sendTransport,
} from "./native-bridge";
import { createWordspackSink } from "./wordspack-writer";

// Dev-проба моста (этап М1a): панель просит фон дернуть посредника и показывает ответ и время.
// Только в `npm run dev` и сборке E2E.

export const BRIDGE_PROBE = "words-ex:bridge-probe";

export interface ProbeRequest {
	channel: typeof BRIDGE_PROBE;
	op: BridgeOp;
	transport: "send" | "connect";
	/** Для `push`: сколько фраз с клипом положить в пакет. */
	clips?: number;
}

export interface ProbeResult {
	reply: BridgeReply;
	ms: number;
	sentBytes: number;
	gotBytes: number;
	terms?: { words: number; expressions: number };
	termsError?: string;
}

const send = sendTransport((host, message) =>
	browser.runtime.sendNativeMessage(host, message as object),
);
const port = portTransport(
	() => browser.runtime.connectNative(BRIDGE_HOST),
	() => browser.runtime.lastError?.message,
);

const VIDEO: VideoMeta = {
	platform: "youtube",
	videoId: "bridge-probe",
	title: "Проба моста",
	channel: "Words EX",
	durationMs: 0,
};

const word = (term: string, meaning: string, startMs: number): WordRow => ({
	id: crypto.randomUUID(),
	videoKey: "youtube:bridge-probe",
	learning: "en",
	cueId: String(startMs),
	startMs,
	endMs: startMs + 3000,
	term,
	lemmas: [term],
	meaning,
	generalMeanings: [meaning],
	example: `Example with ${term}.`,
	createdAt: Date.now(),
});

/** Пакет пробы: два слова и `clips` фраз-карточек с тихим клипом по 3 секунды. */
function samplePack(clips: number): ExportPack {
	const silence: ExportClip = {
		bytes: wavBytes(new Float32Array(WAV_RATE * 3), WAV_RATE),
		ext: "wav",
		seconds: 3,
	};
	const map = new Map<string, ExportClip>();
	const phrases: ExportPhrase[] = [];
	for (let i = 0; i < clips; i++) {
		map.set(`probe-${i}`, silence);
		phrases.push({
			text: `Probe phrase ${i + 1}.`,
			startMs: 10_000 + i * 4000,
			firstAt: Date.now(),
			audioKey: `probe-${i}`,
			translation: `Фраза пробы ${i + 1}.`,
		});
	}
	return {
		video: VIDEO,
		words: [
			word("curmudgeonly", "ворчливый", 5000),
			word("bamboozle", "одурачить", 7000),
		],
		phrases,
		clips: map,
	};
}

const size = (value: unknown) => JSON.stringify(value ?? null).length;

async function run(req: ProbeRequest): Promise<ProbeResult> {
	const transport = req.transport === "connect" ? port : send;
	let extra: Record<string, unknown> | undefined;
	if (req.op === "push") {
		const file = createWordspackSink({
			version: browser.runtime.getManifest().version,
		}).write(samplePack(req.clips ?? 0));
		extra = { name: file.name, pack: bytesToBase64(file.bytes) };
	}
	const started = performance.now();
	const reply = await callBridge(transport, req.op, extra);
	const ms = Math.round(performance.now() - started);
	const result: ProbeResult = {
		reply,
		ms,
		sentBytes: size({ v: 1, op: req.op, ...extra }),
		gotBytes: size(reply),
	};
	if (req.op === "snapshot" && reply.ok) {
		try {
			const terms = knownTerms(reply.value as KnownPack);
			result.terms = {
				words: terms.words.length,
				expressions: terms.expressions.length,
			};
		} catch (e) {
			result.termsError = e instanceof Error ? e.message : String(e);
		}
		// В панель — без тела: оно может весить около мегабайта.
		const value = reply.value as KnownPack & { changedAt?: string };
		result.reply = {
			ok: true,
			value: {
				changedAt: value.changedAt,
				profiles: value.profiles,
				decks: value.decks,
				entries: value.entries.length,
			},
		};
	}
	return result;
}

/** В фоне. */
export function serveBridgeProbe() {
	browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
		const req = msg as ProbeRequest | undefined;
		if (req?.channel !== BRIDGE_PROBE) return;
		run(req).then(sendResponse, (error: unknown) =>
			sendResponse({
				reply: { ok: false, code: "unknown", error: String(error) },
				ms: 0,
				sentBytes: 0,
				gotBytes: 0,
			} satisfies ProbeResult),
		);
		return true;
	});
}

/** В панели. */
export async function probeBridge(
	req: Omit<ProbeRequest, "channel">,
): Promise<ProbeResult> {
	return (await browser.runtime.sendMessage({
		channel: BRIDGE_PROBE,
		...req,
	})) as ProbeResult;
}
