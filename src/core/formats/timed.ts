import { parseTimingLine } from "./text";

export interface CueBlock {
	startMs: number;
	endMs: number;
	/** Строки реплики как в файле, пустые тоже (пустую строку внутри текста убирает доводка). */
	lines: string[];
}

interface Row {
	text: string;
	/** Строке предшествует пустая строка. */
	afterBlank: boolean;
}

/**
 * Построчный разбор SRT и VTT: реплика начинается со строки тайминга и кончается перед следующей.
 * Номер или id следующей реплики (непустая строка после пустой прямо перед таймингом) в текст не входит;
 * пустая строка внутри текста реплику не рвёт. Текст — с `\n`, без BOM.
 */
export function scanCueBlocks(
	text: string,
	opts: {
		isIdLine: (line: string) => boolean;
		/** Блок, который пропускаем целиком до пустой строки (`NOTE`, `STYLE`, заголовок). */
		isSkipBlock?: (line: string) => boolean;
	},
): CueBlock[] {
	const lines = text.split("\n");
	const blocks: { startMs: number; endMs: number; rows: Row[] }[] = [];
	let cur: (typeof blocks)[number] | null = null;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? "";
		const afterBlank = i === 0 || (lines[i - 1] ?? "").trim() === "";
		if (afterBlank && opts.isSkipBlock?.(line)) {
			while (i < lines.length && (lines[i] ?? "").trim() !== "") i++;
			cur = null;
			continue;
		}
		const time = parseTimingLine(line);
		if (time) {
			const last = cur?.rows.at(-1);
			if (cur && last?.afterBlank && opts.isIdLine(last.text.trim()))
				cur.rows.pop();
			cur = { ...time, rows: [] };
			blocks.push(cur);
		} else if (cur) {
			cur.rows.push({ text: line, afterBlank });
		}
	}
	return blocks.map((block) => ({
		startMs: block.startMs,
		endMs: block.endMs,
		lines: block.rows.map((row) => row.text),
	}));
}
