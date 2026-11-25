import type { Cue } from "./cues";

// Очистка субтитров (F1): SDH-пометки, строки из одних ♪, говорящие. Чистая функция:
// настройка «убирать SDH-пометки» (этап 27) просто не будет её вызывать.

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
