import { cleanCues } from "./clean";
import type { WordRow } from "./collection";
import { firstMatch, timeCode, tokenSets } from "./collection";
import { visibleCues } from "./compare";
import { tokenize, withoutGaps } from "./cues";
import { type DictEntry, dictKey } from "./dictionary";
import { videoTitle } from "./episode-status";
import { peekTranslation, type WordsFile } from "./export";
import { t } from "./i18n";
import { type LangCode, langName, langOfCode } from "./languages";
import type { TranslationRecord } from "./translation";
import {
	coversVideo,
	fileBase,
	type TrackKind,
	type TrackRecord,
	type VideoMeta,
} from "./video";

// Экспорт субтитров (F11): SRT, Markdown, простой текст и списки слов серии.

/** Реплика для файла: строки с говорящими и перевод (пустая строка — перевода нет). */
export interface SubtitleLine {
	startMs: number;
	endMs: number;
	lines: { speaker: string | null; text: string }[];
	ru: string;
}

/** Слово или выражение для списка: где впервые встретилось в серии. Значения нет — пустая строка. */
export interface MarkedTerm {
	term: string;
	meaning: string;
	startMs: number;
}

/**
 * Что нужно для файлов. `trackId` пустой — дорожки нет. `marked` — всё, что горит зелёным в серии
 * (слова из Words и коллекции), `fresh` — отмеченные «+» в этой серии.
 */
export interface SubtitlesDraft {
	video: VideoMeta;
	trackId: string;
	lines: SubtitleLine[];
	marked: MarkedTerm[];
	fresh: MarkedTerm[];
	/**
	 * Язык значений (27h, Я4a-2): «перевод» в файлах — на нём; совпал с языком дорожки — простой
	 * язык. Нет — русский.
	 */
	lang?: LangCode;
	/** Язык дорожки (Я8b): оригинал в имени файла. Нет — английский. */
	trackLang?: LangCode;
}

/** Хранилище экспорта субтитров; БД живёт в фоне. */
export interface SubtitleStore {
	/** `lang` — язык дорожки, которую вкладка показывает сейчас (Я8b): экспорт берёт её язык. */
	subtitlesDraft(
		videoKey: string,
		lang?: LangCode,
	): Promise<SubtitlesDraft | null>;
	/** Язык дорожки, которую возьмёт экспорт (Я8b): имя файла в панели до скачивания. */
	subtitlesLang?(videoKey: string, lang?: LangCode): Promise<LangCode>;
}

type LinkAt = (ms: number) => string | undefined;

// Свой файл (Л5) пользователь выбрал сам — он раньше пойманных.
const KIND_ORDER: Record<TrackKind, number> = {
	file: 0,
	human: 1,
	cc: 2,
	asr: 3,
};
const endOf = (track: TrackRecord) =>
	track.cues.reduce((max, cue) => Math.max(max, cue.endMs), 0);

/**
 * Языки экспорта по порядку (Я8b): дорожка, которую вкладка показывает сейчас; язык, выбранный
 * для видео в «Серии»; изучаемые — от самой свежей их дорожки; английский — как до блока Я.
 */
export function exportLangs(
	tracks: readonly Pick<TrackRecord, "lang" | "fetchedAt">[],
	opts: {
		shown?: LangCode | null;
		chosen?: LangCode | null;
		learnings?: readonly LangCode[];
	} = {},
): LangCode[] {
	const fresh = new Map<LangCode, number>();
	for (const track of tracks) {
		const lang = langOfCode(track.lang);
		if (lang && (opts.learnings ?? []).includes(lang))
			fresh.set(lang, Math.max(fresh.get(lang) ?? 0, track.fetchedAt));
	}
	const learned = [...fresh].sort((a, b) => b[1] - a[1]).map(([lang]) => lang);
	const order = [opts.shown, opts.chosen, ...learned, "en" as const];
	return [...new Set(order.filter((lang): lang is LangCode => !!lang))];
}

/**
 * Дорожка для экспорта: первого языка из `langs`, у которого она есть (Я8b); среди них —
 * покрывающая видео, люди раньше CC и автосубтитров.
 */
export function pickSubtitleTrack(
	tracks: readonly TrackRecord[],
	durationMs: number,
	langs: readonly LangCode[] = ["en"],
): TrackRecord | null {
	const covers = (track: TrackRecord) =>
		coversVideo(endOf(track), durationMs) ? 0 : 1;
	const usable = tracks.filter((track) => track.cues.length > 0);
	const lang = langs.find((code) =>
		usable.some((track) => langOfCode(track.lang) === code),
	);
	return (
		usable
			.filter((track) => lang && langOfCode(track.lang) === lang)
			.sort(
				(a, b) =>
					covers(a) - covers(b) ||
					KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
					b.fetchedAt - a.fetchedAt,
			)[0] ?? null
	);
}

/** Запись перевода, по которой режутся автосубтитры: облачная, новее, полнее. */
export function baseRecord(
	records: readonly TranslationRecord[],
): TranslationRecord | null {
	return (
		[...records].sort(
			(a, b) =>
				Number(a.provider === "chrome") - Number(b.provider === "chrome") ||
				b.promptVersion - a.promptVersion ||
				Object.keys(b.byCue).length - Object.keys(a.byCue).length ||
				(a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
		)[0] ?? null
	);
}

/** Реплики дорожки так, как их видит зритель, с лучшим переводом каждой. */
export function subtitleLines(
	track: TrackRecord,
	records: readonly TranslationRecord[],
): SubtitleLine[] {
	let cues = cleanCues(track.cues);
	const base = baseRecord(records);
	if (track.words && base)
		cues = cleanCues(visibleCues({ cues, words: track.words }, base));
	return cues.map((cue) => ({
		startMs: cue.startMs,
		endMs: cue.endMs,
		// Невидимый разделитель японского ASR (Я9a) в файлы не идёт.
		lines: withoutGaps(cue.text)
			.split("\n")
			.map((text, i) => ({
				speaker: cue.speakers?.[i] ?? null,
				text,
			})),
		ru: peekTranslation(records, cue.id),
	}));
}

/** Время реплик — во время видео: свой файл бывает сдвинут (Л5, Л6, DECISIONS п. 232). */
export function shiftLines(lines: SubtitleLine[], ms: number): SubtitleLine[] {
	if (!ms) return lines;
	return lines.map((line) => {
		const startMs = Math.max(0, line.startMs + ms);
		return { ...line, startMs, endMs: Math.max(startMs, line.endMs + ms) };
	});
}

/** Где слово впервые встретилось — во времени видео. */
export function shiftTerms(terms: MarkedTerm[], ms: number): MarkedTerm[] {
	if (!ms) return terms;
	return terms.map((term) => ({
		...term,
		startMs: Math.max(0, term.startMs + ms),
	}));
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** Время SRT: `01:02:03,004`. */
export function srtTime(ms: number): string {
	const total = Math.max(0, Math.round(ms));
	const h = Math.floor(total / 3_600_000);
	const m = Math.floor((total % 3_600_000) / 60_000);
	const s = Math.floor((total % 60_000) / 1000);
	return `${pad(h)}:${pad(m)}:${pad(s)},${pad(total % 1000, 3)}`;
}

const nonEmpty = (lines: readonly string[]) =>
	lines.map((line) => line.trim()).filter(Boolean);

// Диалог — несколько строк: каждой своё тире.
const dialogue = (lines: string[]) =>
	lines.length > 1 ? lines.map((line) => `- ${line}`) : lines;

/** SRT с BOM. Двуязычный: под английскими строками идут русские. */
export function toSrt(
	lines: readonly SubtitleLine[],
	bilingual: boolean,
): string {
	const blocks: string[] = [];
	for (const line of lines) {
		const en = nonEmpty(line.lines.map((l) => l.text));
		if (!en.length) continue;
		const text = [
			...dialogue(en),
			...(bilingual ? dialogue(nonEmpty(line.ru.split("\n"))) : []),
		];
		const end = Math.max(line.endMs, line.startMs + 1);
		blocks.push(
			[
				String(blocks.length + 1),
				`${srtTime(line.startMs)} --> ${srtTime(end)}`,
				...text,
			].join("\n"),
		);
	}
	return `﻿${blocks.map((block) => `${block}\n\n`).join("")}`;
}

/** Экранирование строчного Markdown и начала строки (заголовок, цитата, список). */
export function mdEscape(text: string): string {
	return text
		.replace(/[\\`*_[\]<>]/g, "\\$&")
		.replace(/^([#>+=|-])/, "\\$1")
		.replace(/^(\d+)([.)])/, "$1\\$2");
}

/** Транскрипт: тайм-код (ссылка, если есть), говорящий, текст и перевод. */
export function toMarkdown(
	video: VideoMeta,
	lines: readonly SubtitleLine[],
	linkAt?: LinkAt,
): string {
	const blocks = [`# ${mdEscape(videoTitle(video))}`];
	for (const line of lines) {
		const text = line.lines.flatMap(({ speaker, text }) =>
			text.trim()
				? [
						`${speaker ? `**${mdEscape(speaker)}:** ` : ""}${mdEscape(text.trim())}`,
					]
				: [],
		);
		if (!text.length) continue;
		const at = timeCode(line.startMs);
		const url = linkAt?.(line.startMs);
		const stamp = url ? `**[${at}](${url})**` : `**${at}**`;
		const ru = nonEmpty(line.ru.split("\n")).map((r) => `*${mdEscape(r)}*`);
		blocks.push([stamp, ...text, ...ru].join("  \n"));
	}
	return `${blocks.join("\n\n")}\n`;
}

/** Текст реплики одной строкой на строку диалога: им же ищутся слова. */
const cueText = (line: SubtitleLine) =>
	nonEmpty(line.lines.map((l) => l.text)).join("\n");

/** Слова, которые надо найти в лемматизаторе: все токены реплик. */
export const subtitleTokens = (lines: readonly SubtitleLine[]): string[] => [
	...new Set(
		lines.flatMap((line) => tokenize(cueText(line)).map((t) => t.text)),
	),
];

/** Слово или выражение, которое ищем в серии. */
export interface TermToFind {
	term: string;
	meaning: string;
	lemmas: readonly string[];
}

/** Слияние по написанию: время — самое раннее, значение — первое непустое. Порядок — по времени. */
function merged(terms: readonly MarkedTerm[]): MarkedTerm[] {
	const byKey = new Map<string, MarkedTerm>();
	for (const term of terms) {
		const key = dictKey(term.term);
		const old = byKey.get(key);
		byKey.set(
			key,
			old
				? {
						term: old.term,
						meaning: old.meaning || term.meaning,
						startMs: Math.min(old.startMs, term.startMs),
					}
				: term,
		);
	}
	return [...byKey.values()].sort(
		(a, b) =>
			a.startMs - b.startMs || (a.term < b.term ? -1 : a.term > b.term ? 1 : 0),
	);
}

/** Что горит зелёным в серии: каждый термин, который нашёлся в репликах, — с первым появлением. */
export function markedTerms(
	lines: readonly SubtitleLine[],
	found: Record<string, DictEntry[]>,
	terms: readonly TermToFind[],
): MarkedTerm[] {
	const cues = lines.map((line) => tokenSets(tokenize(cueText(line)), found));
	const out: MarkedTerm[] = [];
	for (const term of terms) {
		const at = firstMatch(cues, term.lemmas);
		const line = lines[at];
		if (line)
			out.push({
				term: term.term,
				meaning: term.meaning,
				startMs: line.startMs,
			});
	}
	return merged(out);
}

/** Отмеченные «+» в этой серии. */
export const freshTerms = (
	words: readonly Pick<WordRow, "term" | "meaning" | "startMs">[],
): MarkedTerm[] =>
	merged(
		words.map(({ term, meaning, startMs }) => ({ term, meaning, startMs })),
	);

/** Простой текст: строка на строку диалога; двуязычный — блоки через пустую строку. */
export function toText(lines: readonly SubtitleLine[], part: TextPart): string {
	const blocks = lines.flatMap((line) => {
		const original = nonEmpty(line.lines.map((l) => l.text));
		const translation = nonEmpty(line.ru.split("\n"));
		const block =
			part === "orig"
				? original
				: part === "tr"
					? translation
					: original.length
						? [...original, ...translation]
						: [];
		return block.length ? [block.join("\n")] : [];
	});
	if (!blocks.length) return "";
	return `${blocks.join(part === "both" ? "\n\n" : "\n")}\n`;
}

/** Что из реплики в файле (Я8b): оригинал, перевод или оба. */
export type TextPart = "orig" | "tr" | "both";

/** Список слов: «слово — значение», без значения — само слово. */
export const toTermList = (terms: readonly MarkedTerm[]): string =>
	terms.length
		? `${terms.map((t) => (t.meaning.trim() ? `${t.term} — ${t.meaning.trim()}` : t.term)).join("\n")}\n`
		: "";

/** Виды файлов экспорта. */
export type SubtitleKind =
	| "srt-orig"
	| "srt-both"
	| "md"
	| "txt-orig"
	| "txt-tr"
	| "txt-both"
	| "words-all"
	| "words-new";

/** «Экспорт субтитров» одной кнопкой: два SRT и Markdown. */
export const DEFAULT_KINDS: readonly SubtitleKind[] = [
	"srt-orig",
	"srt-both",
	"md",
];

/** Подпись вида для панели. */
export const KIND_LABELS = (): Record<SubtitleKind, string> => ({
	"srt-orig": t("SRT original", "SRT оригинал"),
	"srt-both": t("SRT original + translation", "SRT оригинал + перевод"),
	md: "Markdown",
	"txt-orig": t("Original text", "Текст оригинала"),
	"txt-tr": t("Translation text", "Текст перевода"),
	"txt-both": t("Original + translation text", "Текст оригинала + перевода"),
	"words-all": t("All green words of the episode", "Все зелёные слова серии"),
	"words-new": t("New words of the episode", "Новые слова серии"),
});

// `{o}` — язык дорожки, `{t}` — язык перевода.
const SUFFIX: Record<SubtitleKind, string> = {
	"srt-orig": "{o}.srt",
	"srt-both": "{o}-{t}.srt",
	md: "md",
	"txt-orig": "{o}.txt",
	"txt-tr": "{t}.txt",
	"txt-both": "{o}-{t}.txt",
	"words-all": "words.txt",
	"words-new": "new-words.txt",
};

/**
 * Хвост имени файла вида: `en-ru.srt`, `md`, `new-words.txt`. Оригинал — код языка дорожки
 * (Я8b): `de.srt`, `de-ru.srt`. Перевод — код языка значений (Я4a-2): `en-de.srt`, `de.txt`;
 * совпал с языком дорожки — пересказ простым языком (27h): `en-simple.srt`, `simple.txt`.
 */
export const fileSuffix = (
	kind: SubtitleKind,
	lang: LangCode = "ru",
	trackLang: LangCode = "en",
) =>
	SUFFIX[kind]
		.replace("{o}", trackLang)
		.replace("{t}", lang === trackLang ? "simple" : lang);

/** Подпись перевода (Я8b): язык значений по имени, совпал с языком дорожки — «простой». */
export function translationLabel(
	lang: LangCode,
	trackLang: LangCode,
	ui: "en" | "ru",
): string {
	if (lang !== trackLang) return langName(lang, ui);
	return t(
		`Simple ${langName(lang, "en")}`,
		`Простой ${langName(lang, "ru").toLowerCase()}`,
	);
}

/** Текст файла вида; пусто — файлу нечего содержать. */
function contentOf(
	draft: SubtitlesDraft,
	kind: SubtitleKind,
	linkAt?: LinkAt,
): string {
	const { lines } = draft;
	if (kind === "srt-orig") return lines.length ? toSrt(lines, false) : "";
	if (kind === "srt-both") return lines.length ? toSrt(lines, true) : "";
	if (kind === "md")
		return lines.length ? toMarkdown(draft.video, lines, linkAt) : "";
	if (kind === "txt-orig") return toText(lines, "orig");
	if (kind === "txt-tr") return toText(lines, "tr");
	if (kind === "txt-both") return toText(lines, "both");
	if (kind === "words-all") return toTermList(draft.marked);
	return toTermList(draft.fresh);
}

const EMPTY = (): Record<SubtitleKind, string> => {
	const none = t("this episode has no subtitles", "субтитров этой серии нет");
	return {
		"srt-orig": none,
		"srt-both": none,
		md: none,
		"txt-orig": none,
		"txt-tr": t("this episode has no translation", "перевода этой серии нет"),
		"txt-both": none,
		"words-all": t(
			"no green words in this episode",
			"зелёных слов в серии нет",
		),
		"words-new": t("no new words in this episode", "новых слов в серии нет"),
	};
};

/** Файлы выбранных видов. Пустой вид — исключение с причиной, ни одного файла. */
export function subtitleFiles(
	draft: SubtitlesDraft,
	kinds: readonly SubtitleKind[] = DEFAULT_KINDS,
	linkAt?: LinkAt,
): WordsFile[] {
	const base = fileBase(draft.video);
	return kinds.map((kind) => {
		const text = contentOf(draft, kind, linkAt);
		if (!text) throw new Error(EMPTY()[kind]);
		return {
			name: `${base}.${fileSuffix(kind, draft.lang, draft.trackLang)}`,
			bytes: new TextEncoder().encode(text),
		};
	});
}

/** Экспорт серии: файлы сохраняются по очереди, сбой любого прерывает остальные. */
export async function exportSubtitles(
	deps: {
		store: SubtitleStore;
		save(file: WordsFile): Promise<void>;
		linkAt?(video: VideoMeta, ms: number): string | undefined;
	},
	videoKey: string,
	kinds: readonly SubtitleKind[] = DEFAULT_KINDS,
	/** Язык дорожки на вкладке сейчас (Я8b); нет — фон выберет сам. */
	shown?: LangCode,
): Promise<{ files: WordsFile[]; lines: number; translated: number }> {
	const draft = await deps.store.subtitlesDraft(videoKey, shown);
	if (!draft) throw new Error("Видео не найдено");
	const files = subtitleFiles(draft, kinds, (ms) =>
		deps.linkAt?.(draft.video, ms),
	);
	for (const file of files) await deps.save(file);
	return {
		files,
		lines: draft.lines.length,
		translated: draft.lines.filter((line) => line.ru.trim() !== "").length,
	};
}
