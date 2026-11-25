import type { Cue } from "../cues";
import { parseAss } from "./ass";
import { sniffFormat } from "./sniff";
import { parseSrt } from "./srt";
import { normalizeText } from "./text";
import { parseTtml } from "./ttml";
import { parseVtt } from "./vtt";

export interface ParsedSubtitles {
	format: "vtt" | "srt" | "ass" | "ttml";
	cues: Cue[];
	/** Язык, объявленный в самом файле: TTML `xml:lang`, VTT `Language:`; иначе `null`. */
	lang: string | null;
	/** TTML `nttm:textType` (`CC`); иначе `null`. */
	textType: string | null;
}

const SNIFF_CHARS = 4000;

/**
 * Текст файла → реплики; формат определяется по содержимому. Не субтитры (плейлист, JSON, мусор) —
 * `null`. TTML разбирается через `DOMParser`: в сервис-воркере его нет — там тоже `null`.
 */
export function parseSubtitleFile(input: string): ParsedSubtitles | null {
	const text = normalizeText(input);
	const format = sniffFormat(text.slice(0, SNIFF_CHARS));
	switch (format) {
		case "vtt": {
			const file = parseVtt(text);
			return { format, cues: file.cues, lang: file.lang, textType: null };
		}
		case "srt":
			return { format, cues: parseSrt(text), lang: null, textType: null };
		case "ass":
			return { format, cues: parseAss(text), lang: null, textType: null };
		case "ttml": {
			if (typeof DOMParser === "undefined") return null;
			const file = parseTtml(text);
			return {
				format,
				cues: file.cues,
				lang: file.lang,
				textType: file.textType,
			};
		}
		default:
			return null;
	}
}
