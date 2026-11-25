import { TIMING_LINE } from "./text";

export type SubFormat =
	| "vtt"
	| "srt"
	| "ass"
	| "ttml"
	| "json"
	| "m3u8"
	| "mpd"
	| "unknown";

const SNIFF_CHARS = 4000;
const TIMING_ANYWHERE = new RegExp(TIMING_LINE.source, "m");

/**
 * Формат файла по началу текста; адрес и расширение не смотрим. Тип ответа учитывается только
 * для JSON: Alloha отдаёт VTT как `application/octet-stream` (DECISIONS п. 206).
 */
export function sniffFormat(head: string, contentType = ""): SubFormat {
	const text = head
		.replace(/^\uFEFF/, "")
		.trimStart()
		.replace(/\r\n?/g, "\n");
	if (/^WEBVTT/.test(text)) return "vtt";
	if (/^#EXTM3U/.test(text)) return "m3u8";
	if (/<MPD[\s>]/.test(text)) return "mpd";
	if (
		/<tt[\s>]/.test(text) ||
		text.includes('xmlns="http://www.w3.org/ns/ttml"')
	)
		return "ttml";
	if (text.includes("[Script Info]") || /^Dialogue:/m.test(text)) return "ass";
	const timing = TIMING_ANYWHERE.exec(text.slice(0, SNIFF_CHARS));
	if (timing) return (timing[1] ?? "").includes(",") ? "srt" : "vtt";
	if (/^[{[]/.test(text) || /json/i.test(contentType)) return "json";
	return "unknown";
}
