import {
	type AsrWord,
	PAUSE_MS,
	WORD_MS,
	WORD_TAIL_MS,
} from "../../../core/asr";
import {
	type Cue,
	hasUnspaced,
	normalizeLines,
	tokenize,
} from "../../../core/cues";

export interface Json3Event {
	tStartMs?: number;
	dDurationMs?: number;
	aAppend?: number;
	segs?: { utf8?: string; tOffsetMs?: number; isSpeakerChange?: boolean }[];
}

const eventsOf = (json: unknown): Json3Event[] => {
	const events = (json as { events?: Json3Event[] } | null)?.events;
	return Array.isArray(events) ? events : [];
};

/** Годный ответ timedtext: есть хоть одно событие с текстом. Пустое тело или `{}` при сбое `pot` — нет. */
export function hasJson3Text(json: unknown): boolean {
	return eventsOf(json).some(
		(event) =>
			!event.aAppend &&
			event.segs?.some((seg) => (seg.utf8 ?? "").trim() !== ""),
	);
}

// Ответ timedtext в формате json3 → фразы. Дорожка от людей; автосубтитры — `parseAsrJson3`.
export function parseJson3(json: unknown): Cue[] {
	const cues: Cue[] = [];
	for (const event of eventsOf(json)) {
		if (event.aAppend || !event.segs) continue;
		const startMs = event.tStartMs ?? 0;
		const endMs = startMs + (event.dDurationMs ?? 0);
		if (endMs <= startMs) continue;
		const text = normalizeLines(
			event.segs.map((seg) => seg.utf8 ?? "").join(""),
		);
		if (text) cues.push({ id: "", startMs, endMs, text });
	}
	cues.sort((a, b) => a.startMs - b.startMs);
	return cues.map((cue, i) => ({ ...cue, id: String(i) }));
}

// Пометки звуков в автосубтитрах: `[music]`, `[applause]`. Это не слова.
const SOUND = /\[[^\]]*\]|\([^)]*\)/g;

interface RawWord {
	text: string;
	startMs: number;
	turn: boolean;
}

// Пауза между кусками — как у нарезки фраз (`segmentWords`): через неё слово не тянется.
const paused = (a: RawWord | undefined, b: RawWord | undefined) =>
	!!a && !!b && b.startMs - a.startMs - WORD_MS >= PAUSE_MS;

/**
 * Японский и тайский ASR приходит кусками без пробелов, слово рвётся даже между событиями
 * (`行き¦まし` | `た`, Я9a). Куски подряд склеиваем и делим `tokenize`: слово берёт начало и
 * смену говорящего у куска, где начинается. Смена говорящего и пауза — граница.
 */
function joinUnspaced(raw: readonly RawWord[]): RawWord[] {
	const out: RawWord[] = [];
	for (let i = 0; i < raw.length; ) {
		const first = raw[i];
		if (!first || !hasUnspaced(first.text)) {
			if (first) out.push(first);
			i++;
			continue;
		}
		let j = i + 1;
		while (
			j < raw.length &&
			hasUnspaced(raw[j]?.text ?? "") &&
			!raw[j]?.turn &&
			!paused(raw[j - 1], raw[j])
		)
			j++;
		const run = raw.slice(i, j);
		const starts: number[] = [];
		let text = "";
		for (const piece of run) {
			starts.push(text.length);
			text += piece.text;
		}
		const pieceAt = (offset: number) => {
			let k = 0;
			while (k + 1 < starts.length && (starts[k + 1] ?? 0) <= offset) k++;
			return k;
		};
		let used = -1;
		const tokens = tokenize(text);
		tokens.forEach((token, n) => {
			const k = pieceAt(token.start);
			// Знаки вокруг слова остаются с ним (`ました。`): по ним режутся фразы.
			const from = n ? token.start : 0;
			const to = tokens[n + 1]?.start ?? text.length;
			out.push({
				text: text.slice(from, to).trim(),
				startMs: run[k]?.startMs ?? first.startMs,
				turn: k > used && (run[k]?.turn ?? false),
			});
			used = Math.max(used, k);
		});
		i = j;
	}
	return out;
}

/**
 * Автосубтитры json3 → поток слов (F1). Сегмент — слово с началом `tStartMs + tOffsetMs`.
 * `>>` и `isSpeakerChange` — смена говорящего, пометки и слова без букв выпадают. Слово, которое
 * `tokenize` делит на части (`a.m.`), делится на слова с тем же началом: одно слово — один токен.
 * Письмо без пробелов — словами `tokenize` по склеенным кускам (`joinUnspaced`).
 */
export function parseAsrJson3(json: unknown): AsrWord[] {
	let raw: RawWord[] = [];
	let turn = false;
	for (const event of eventsOf(json)) {
		if (event.aAppend || !event.segs) continue;
		for (const seg of event.segs) {
			const utf8 = seg.utf8 ?? "";
			if (seg.isSpeakerChange || utf8.includes(">>")) turn = true;
			const startMs = (event.tStartMs ?? 0) + (seg.tOffsetMs ?? 0);
			const parts = utf8.replace(SOUND, " ").replace(/>>/g, " ").split(/\s+/);
			for (const part of parts) {
				const tokens = tokenize(part);
				tokens.forEach((token, k) => {
					const end = tokens[k + 1]?.start ?? part.length;
					raw.push({
						text: part.slice(k ? token.start : 0, end).trim(),
						startMs,
						turn,
					});
					turn = false;
				});
			}
		}
	}
	raw.sort((a, b) => a.startMs - b.startMs);
	raw = joinUnspaced(raw);
	return raw.map((word, i) => {
		// Конец — начало следующего слова с другим временем: части одного слова звучат вместе.
		let next = i + 1;
		while (raw[next] && (raw[next]?.startMs ?? 0) <= word.startMs) next++;
		const nextStart = raw[next]?.startMs ?? Number.POSITIVE_INFINITY;
		return {
			text: word.text,
			startMs: word.startMs,
			endMs: Math.min(nextStart, word.startMs + WORD_TAIL_MS),
			...(word.turn && i ? { turn: true as const } : {}),
		};
	});
}
