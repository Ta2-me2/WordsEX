import type { Cue } from "../cues";
import { finalizeCues, normalizeText } from "./text";
import { scanCueBlocks } from "./timed";

/** SRT → фразы: запятая в миллисекундах, HTML-теги, `{\an8}`, лишние пустые строки, пропущенные номера. */
export function parseSrt(text: string): Cue[] {
	const blocks = scanCueBlocks(normalizeText(text), {
		isIdLine: (line) => /^\d+$/.test(line),
	});
	return finalizeCues(
		blocks.map((block) => ({
			startMs: block.startMs,
			endMs: block.endMs,
			lines: block.lines.map((line) => ({ text: line, speaker: null })),
		})),
	);
}
