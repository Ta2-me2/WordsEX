import { type Cue, type Token, tokenize } from "./cues";

// Очистка субтитров (F1): SDH-пометки, строки из одних ♪, говорящие. Навигация, перевод и кэш
// всегда идут по очищенным репликам; галочка «Remove SDH marks» (27k) только показывает
// реплику как есть — `rawView`.

// Начало строки диалога: тире или `>>` (смена говорящего в субтитрах YouTube).
const TURN = /^(?:[-–—]|>>)\s*/;
// `[boy 1] Hey` — говорящий в скобках, если за скобкой есть речь.
const BRACKET_SPEAKER = /^\[([^\]\n]+)\]\s*/;
// `JOEY: Hi`, `MAN 1: Hi`, `DR. SMITH: Hi` — только капсом: `Listen: you` — это речь.
const CAPS_SPEAKER = /^([A-Z][A-Z0-9'.-]*(?: [A-Z0-9][A-Z0-9'.-]*){0,3}):\s+/;
// Пометки звуков: `[door creaks]`, `(laughs)`, в том числе через перенос строки.
const SOUND = /\[[^\]]*\]|\([^)]*\)/g;
const WORDY = /[\p{L}\p{N}]/u;
// Первое слово пометки, после которого скобка — звук, а не имя: `[in Spanish]`, `[music] ♪ …`.
const NOT_SPEAKER = new Set([
	"in",
	"on",
	"over",
	"music",
	"laughter",
	"applause",
	"silence",
	"static",
	"indistinct",
	"inaudible",
]);

/** Скобка в начале строки — имя говорящего, а не звук: `[boy 1]`, `[Roman]`, `[James]`, но не `[sighs]`, `[LAUGHS]`. */
export function isSpeakerTag(tag: string): boolean {
	const words = tag.trim().split(/\s+/);
	const first = words[0]?.toLowerCase() ?? "";
	const last = words.at(-1) ?? "";
	if (words.length > 3 || /[,"“”]/.test(tag) || NOT_SPEAKER.has(first))
		return false;
	if (/\d$/.test(last)) return true;
	// Глагол звука: sighs, panting, gasped. Имя с заглавной (`James`) — не глагол, капс (`LAUGHS`) — глагол.
	const capitalized = /^\p{Lu}\p{Ll}/u.test(last);
	return capitalized || !/(?:s|ing|ed)$/i.test(last);
}

interface Line {
	turn: boolean;
	speaker: string | null;
	rest: string;
}

// Тире и говорящий в начале строки — до удаления скобок: `[boy 1]` иначе пропал бы как звук.
function splitLine(line: string): Line {
	const dash = TURN.exec(line);
	let rest = dash ? line.slice(dash[0].length) : line;
	let speaker: string | null = null;
	const bracket = BRACKET_SPEAKER.exec(rest);
	const afterBracket = bracket ? rest.slice(bracket[0].length) : "";
	if (
		bracket?.[1] &&
		isSpeakerTag(bracket[1]) &&
		WORDY.test(afterBracket.replace(SOUND, ""))
	) {
		speaker = bracket[1].trim();
		rest = afterBracket;
	} else {
		const caps = CAPS_SPEAKER.exec(rest);
		if (caps?.[1] && /[A-Z]/.test(caps[1])) {
			speaker = caps[1];
			rest = rest.slice(caps[0].length);
		}
	}
	return { turn: Boolean(dash), speaker, rest };
}

/** Реплика без пометок и с говорящими по строкам; `null` — после очистки слов не осталось. */
export function cleanCue(cue: Cue): Cue | null {
	const lines = cue.text.split("\n").map(splitLine);
	// Скобка через перенос заменяется своими переносами: строки не сдвигаются.
	const rests = lines
		.map((line) => line.rest)
		.join("\n")
		.replace(SOUND, (sound) => sound.replace(/[^\n]/g, ""))
		.split("\n");

	const turns: { speaker: string | null; parts: string[] }[] = [];
	lines.forEach((line, i) => {
		let text = (rests[i] ?? "").replace(/\s+/g, " ").trim();
		// Тире после пометки (`[sighs] - Hey`) — всё равно начало строки диалога.
		const lateDash = TURN.exec(text);
		if (lateDash) text = text.slice(lateDash[0].length);
		// Строка без тире — перенос внутри той же реплики.
		let target = turns.at(-1);
		if (line.turn || lateDash || !target) {
			target = { speaker: null, parts: [] };
			turns.push(target);
		}
		// Говорящий из текста (`JOEY:`, `[boy 1]`) главнее; иначе тот, что дал парсер (`<v>` в VTT, Name в ASS).
		target.speaker ??= line.speaker ?? cue.speakers?.[i] ?? null;
		// Строка только из ♪ или пунктуации выпадает.
		if (WORDY.test(text)) target.parts.push(text);
	});

	const kept = turns.filter((turn) => turn.parts.length);
	if (!kept.length) return null;
	const speakers = kept.map((turn) => turn.speaker);
	return {
		id: cue.id,
		startMs: cue.startMs,
		endMs: cue.endMs,
		text: kept.map((turn) => turn.parts.join(" ")).join("\n"),
		...(speakers.some(Boolean) ? { speakers } : {}),
	};
}

/** Очистка дорожки. Пустые реплики выпадают из навигации, id остальных не меняются. */
export function cleanCues(cues: readonly Cue[]): Cue[] {
	return cues.flatMap((cue) => cleanCue(cue) ?? []);
}

/** Отрезок пометки в исходном тексте реплики: `[start, end)`. */
export interface Span {
	start: number;
	end: number;
}

/**
 * Пометки реплики, которые убирает `cleanCue`: звуки в скобках (`[door creaks]`, `(laughs)`,
 * `[boy 1]`) и говорящий капсом в начале строки (`JOEY:`). Тире и ♪ пометками не считаются:
 * в них нет слов.
 */
export function sdhMarks(text: string): Span[] {
	const marks: Span[] = [];
	let offset = 0;
	for (const line of text.split("\n")) {
		const dash = TURN.exec(line);
		const at = dash ? dash[0].length : 0;
		const rest = line.slice(at);
		const bracket = BRACKET_SPEAKER.exec(rest);
		// Как в `splitLine`: после говорящего в скобках капс уже не ищем.
		const speaker =
			bracket?.[1] &&
			isSpeakerTag(bracket[1]) &&
			WORDY.test(rest.slice(bracket[0].length).replace(SOUND, ""));
		if (!speaker) {
			const caps = CAPS_SPEAKER.exec(rest);
			if (caps?.[1] && /[A-Z]/.test(caps[1]))
				marks.push({
					start: offset + at,
					end: offset + at + caps[1].length + 1,
				});
		}
		offset += line.length + 1;
	}
	for (const m of text.matchAll(SOUND))
		marks.push({ start: m.index, end: m.index + m[0].length });
	return marks.sort((a, b) => a.start - b.start);
}

/** Реплика как есть (27k): исходный текст, его слова с номерами очищенной реплики и пометки. */
export interface RawView {
	text: string;
	/** Слова вне пометок; `i` — номер того же слова в очищенном тексте. */
	tokens: Token[];
	marks: Span[];
}

/**
 * Исходный текст реплики для показа с пометками. Номера слов остаются от очищенного текста:
 * попап, идиомы, подсветка и коллекция работают по ним. Слова не сошлись по порядку — `null`:
 * показываем очищенную реплику.
 */
export function rawView(raw: string, clean: string): RawView | null {
	if (raw === clean) return null;
	const marks = sdhMarks(raw);
	const inMark = (t: Token) =>
		marks.some((m) => t.start < m.end && m.start < t.end);
	const own = tokenize(raw).filter((t) => !inMark(t));
	const target = tokenize(clean);
	if (own.length !== target.length) return null;
	const tokens: Token[] = [];
	for (const [k, t] of own.entries()) {
		if (t.text !== target[k]?.text) return null;
		tokens.push({ ...t, i: k });
	}
	return { text: raw, tokens, marks };
}
