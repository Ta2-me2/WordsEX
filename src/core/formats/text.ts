import { type Cue, normalizeLines } from "../cues";

// Общие помощники парсеров субтитров (этап Л2): время, теги, сущности, кодировка, доводка реплик.

// Отметка времени: `[[ч:]м]м:сс[.,]ммм`. Часов может не быть, минут бывает больше 59.
const TS_SOURCE = "(?:\\d+:)?\\d+:\\d{2}[.,]\\d{1,3}";
const CLOCK = /^(?:(\d+):)?(\d+):(\d{2})[.,](\d{1,3})$/;
/** Строка «время --> время [настройки]». */
export const TIMING_LINE = new RegExp(
	`^\\s*(${TS_SOURCE})\\s*-->\\s*(${TS_SOURCE})(?:[ \\t].*)?$`,
);

/** Время `[[ч:]м]м:сс[.,]ммм` → мс. Дробная часть дополняется нулями справа: `5` → 500, `25` → 250. Не время — `null`. */
export function parseClock(value: string): number | null {
	const match = CLOCK.exec(value.trim());
	if (!match) return null;
	const [, hours, minutes, seconds, fraction] = match;
	const ms = Number((fraction ?? "").padEnd(3, "0"));
	return (
		(Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds)) *
			1000 +
		ms
	);
}

/** «время --> время …» → время начала и конца. Не строка тайминга — `null`. */
export function parseTimingLine(
	line: string,
): { startMs: number; endMs: number } | null {
	const match = TIMING_LINE.exec(line);
	if (!match) return null;
	const startMs = parseClock(match[1] ?? "");
	const endMs = parseClock(match[2] ?? "");
	return startMs === null || endMs === null ? null : { startMs, endMs };
}

/** Текст файла для парсеров: без BOM, `\r\n` и `\r` — `\n`. */
export const normalizeText = (text: string): string =>
	text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");

const NAMED: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	lrm: "",
	rlm: "",
};

function codePoint(value: number): string | null {
	return Number.isInteger(value) && value >= 0 && value <= 0x10ffff
		? String.fromCodePoint(value)
		: null;
}

/** Убирает теги и коды, раскрывает сущности. Сущности — после тегов: `&lt;i&gt;` остаётся текстом `<i>`. */
export function plainText(line: string): string {
	return line
		.replace(/<rt>[\s\S]*?<\/rt>/gi, "")
		.replace(/<\/?[A-Za-z0-9][^<>\n]*>/g, "")
		.replace(/\{[^}]*\}/g, "")
		.replace(
			/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi,
			(whole, dec?: string, hex?: string, name?: string) => {
				if (dec) return codePoint(Number(dec)) ?? whole;
				if (hex) return codePoint(Number.parseInt(hex, 16)) ?? whole;
				return NAMED[(name ?? "").toLowerCase()] ?? whole;
			},
		);
}

/** Байты файла → текст: BOM UTF-8 и UTF-16, иначе UTF-8 строго, при ошибке — windows-1251. BOM срезан. */
export function decodeSubtitleBytes(bytes: ArrayBuffer | Uint8Array): string {
	const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	if (u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf)
		return new TextDecoder("utf-8").decode(u8.subarray(3));
	if (u8[0] === 0xff && u8[1] === 0xfe)
		return new TextDecoder("utf-16le").decode(u8.subarray(2));
	if (u8[0] === 0xfe && u8[1] === 0xff)
		return new TextDecoder("utf-16be").decode(u8.subarray(2));
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(u8);
	} catch {
		return new TextDecoder("windows-1251").decode(u8);
	}
}

/** Реплика из парсера: по строкам, у каждой — свой говорящий. */
export interface RawCue {
	startMs: number;
	endMs: number;
	lines: { text: string; speaker: string | null }[];
}

/**
 * Общая доводка: теги и сущности убраны, пустые строки и реплики выпадают (строка — вместе с говорящим),
 * реплики с `endMs ≤ startMs` выпадают, порядок — по началу (стабильно), точные дубли выпадают, id — по порядку.
 */
export function finalizeCues(raw: readonly RawCue[]): Cue[] {
	const seen = new Set<string>();
	const sorted = raw
		.filter((cue) => cue.endMs > cue.startMs)
		.map((cue) => ({
			startMs: cue.startMs,
			endMs: cue.endMs,
			lines: cue.lines
				.map((line) => ({
					text: normalizeLines(plainText(line.text)),
					speaker: line.speaker,
				}))
				.filter((line) => line.text),
		}))
		.filter((cue) => cue.lines.length)
		.sort((a, b) => a.startMs - b.startMs);
	const cues: Cue[] = [];
	for (const cue of sorted) {
		const text = cue.lines.map((line) => line.text).join("\n");
		const key = `${cue.startMs}|${cue.endMs}|${text}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const speakers = cue.lines.map((line) => line.speaker);
		cues.push({
			id: String(cues.length),
			startMs: cue.startMs,
			endMs: cue.endMs,
			text,
			...(speakers.some(Boolean) ? { speakers } : {}),
		});
	}
	return cues;
}
