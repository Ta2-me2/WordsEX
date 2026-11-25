import type { Cue } from "../cues";
import { finalizeCues, normalizeText, parseClock } from "./text";
import { scanCueBlocks } from "./timed";

export interface VttFile {
	cues: Cue[];
	/** `Language:` из заголовка файла. */
	lang: string | null;
	/** `X-TIMESTAMP-MAP`: читаем, но время реплик не сдвигаем — склейка кусков HLS это этап Л7. */
	timestampMap: { mpegts: number; localMs: number } | null;
}

// Голос: `<v Имя>` или `<v.класс Имя>`.
const VOICE = /<v(?:\.[^\s>]*)?\s+([^>]*)>/;

function header(text: string): string[] {
	if (!text.startsWith("WEBVTT")) return [];
	const lines = text.split("\n");
	const end = lines.findIndex((line) => line.trim() === "");
	return end < 0 ? lines : lines.slice(0, end);
}

function timestampMap(lines: string[]): VttFile["timestampMap"] {
	const line = lines.find((l) => l.includes("X-TIMESTAMP-MAP="));
	const mpegts = /MPEGTS:(\d+)/.exec(line ?? "")?.[1];
	const local = /LOCAL:([^,\s]+)/.exec(line ?? "")?.[1];
	const localMs = local === undefined ? null : parseClock(local);
	return mpegts === undefined || localMs === null
		? null
		: { mpegts: Number(mpegts), localMs };
}

/**
 * WebVTT → фразы. Блоки `NOTE`, `STYLE`, `REGION` и заголовок пропускаются, часы необязательны,
 * минут бывает больше 59. `<v Имя>` → говорящий строки; две строки с голосами — диалог, строкам ставится тире.
 */
export function parseVtt(input: string): VttFile {
	const text = normalizeText(input);
	const head = header(text);
	const blocks = scanCueBlocks(text, {
		isIdLine: (line) => line !== "" && !line.includes("-->"),
		isSkipBlock: (line) => /^(WEBVTT|NOTE|STYLE|REGION)(\s|$)/.test(line),
	});
	const cues = finalizeCues(
		blocks.map((block) => {
			const voiced = block.lines.filter(
				(line) => line.trim() && VOICE.test(line),
			).length;
			return {
				startMs: block.startMs,
				endMs: block.endMs,
				lines: block.lines.map((line) => {
					const speaker = VOICE.exec(line)?.[1]?.trim() || null;
					const dash =
						voiced >= 2 &&
						speaker !== null &&
						!/^[-–—]/.test(line.replace(VOICE, "").trim());
					return { text: dash ? `- ${line}` : line, speaker };
				}),
			};
		}),
	);
	return {
		cues,
		lang: /^Language:\s*(\S+)/m.exec(head.join("\n"))?.[1] ?? null,
		timestampMap: timestampMap(head),
	};
}
