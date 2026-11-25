import type { Cue } from "./cues";
import { tokenize } from "./cues";
import { dictKey } from "./dictionary";
import { functionWord } from "./function-words";
import { coversVideo, type TrackKind } from "./video";

// Выбор английской дорожки среди пойманных на любом сайте (этап Л2, SPEC F1 и F15). Язык берём из
// srclang, файла, подписи, адреса и текста; из нескольких английских — полную без пометок SDH.

/** Сколько первых реплик смотрим, определяя язык по тексту. */
const TEXT_SAMPLE = 200;
/** Доля латиницы среди латиницы и кириллицы, с которой текст — кандидат в английский. */
const LATIN_MIN = 0.8;
/** Доля служебных слов английского (`function-words.ts`) в таком тексте: у испанского и французского она ниже. */
const FUNCTION_MIN = 0.25;
/** Доля `і ї є ґ` среди кириллицы, с которой текст украинский: в русском их нет, в украинском — несколько процентов. */
const UK_MIN = 0.02;
/** Доля реплик с пометками звуков, с которой дорожка считается SDH, даже если подпись молчит. */
export const SDH_SHARE = 0.08;
/** Сколько первых реплик ищем слово «commentary»: оно звучит в начале дорожки комментария. */
const COMMENTARY_SCAN = 30;
/** Окно совпадения начал реплик двух дорожек: русская дорожка dexterfan.me идёт на 0,45 с позже, остаётся ± разброс. */
const MATCH_WINDOW_MS = 250;
/** Диалоги и их перевод совпадают по времени почти целиком; ниже этой доли — другая дорожка (комментарий). */
const MATCH_MIN = 0.3;
/** Дорожка короче в сравнение по времени не идёт: на малом числе реплик доля случайна. */
const COMPARE_MIN_CUES = 50;

/** Пойманная дорожка: то, что знает источник (этап Л3), и разобранный файл. */
export interface TrackCandidate {
	/** Непрозрачный id источника. */
	id: string;
	/** Подпись `<track>` или `textTrack`; нет — пустая строка. */
	label: string;
	/** `srclang` или `textTrack.language`; пусто у embf и Alloha. */
	srclang: string;
	/** Адрес файла; нет — пустая строка. */
	url: string;
	/** Язык, объявленный в файле (`ParsedSubtitles.lang`). */
	fileLang: string | null;
	/** Вывод парсера, до очистки. */
	cues: Cue[];
}

export type Variant = "full" | "sdh" | "forced" | "unknown";
export type LangSource = "srclang" | "file" | "label" | "url" | "text";
export type Reject = "empty" | "not-en" | "forced" | "commentary" | "short";

export interface TrackVerdict {
	id: string;
	lang: string | null;
	langBy: LangSource | null;
	variant: Variant;
	commentary: boolean;
	sdhShare: number;
	endMs: number;
	covers: boolean;
	/** Почему дорожку нельзя взять сами; `null` — можно. */
	reject: Reject | null;
}

const LANG_NAMES: Record<string, string> = {
	eng: "en",
	english: "en",
	rus: "ru",
	russian: "ru",
	ukr: "uk",
	ukrainian: "uk",
};

/** Код языка: `en-US` → `en`, `eng` → `en`; пусто и `und` — `null`. */
export function normalizeLang(code: string): string | null {
	const first = code.trim().toLowerCase().split(/[-_]/)[0] ?? "";
	if (!first || first === "und") return null;
	return Object.hasOwn(LANG_NAMES, first)
		? (LANG_NAMES[first] ?? first)
		: first;
}

// `\b` не знает кириллицы: границы слова — через соседние буквы.
const WORD_START = "(?<!\\p{L})";
const WORD_END = "(?!\\p{L})";
const LABEL_LANGS: readonly [string, RegExp][] = [
	[
		"en",
		new RegExp(`${WORD_START}(?:en|eng|english|англ\\p{L}*)${WORD_END}`, "iu"),
	],
	[
		"ru",
		new RegExp(`${WORD_START}(?:ru|rus|russian|рус\\p{L}*)${WORD_END}`, "iu"),
	],
	[
		"uk",
		new RegExp(
			`${WORD_START}(?:uk|ua|ukr|ukrainian|укр\\p{L}*)${WORD_END}`,
			"iu",
		),
	],
];
const FORCED = /forced|форс|вимушен|примусов/iu;
const SDH = new RegExp(
	`${WORD_START}(?:sdh|cc|hi)${WORD_END}|hearing|глух|слабослыш`,
	"iu",
);
const FULL = /full|полн|повн/iu;
const COMMENT_LABEL = /comment|коммент|комент/iu;

/** Язык, вид и «комментарий» по подписи: «Eng. full - 1», «(Russian) Forced», «Рус. полные - 3». */
export function labelInfo(label: string): {
	lang: string | null;
	variant: Variant;
	commentary: boolean;
} {
	let lang: string | null = null;
	let at = Number.POSITIVE_INFINITY;
	for (const [code, re] of LABEL_LANGS) {
		const index = re.exec(label)?.index;
		if (index !== undefined && index < at) {
			lang = code;
			at = index;
		}
	}
	const variant: Variant = FORCED.test(label)
		? "forced"
		: SDH.test(label)
			? "sdh"
			: FULL.test(label)
				? "full"
				: "unknown";
	return { lang, variant, commentary: COMMENT_LABEL.test(label) };
}

/** Язык по метке в пути или запросе адреса (`en_344458.vtt`, `?lang=eng`); хост не смотрим. */
export function langFromUrl(url: string): string | null {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	let path = parsed.pathname;
	try {
		path = decodeURIComponent(path);
	} catch {
		// битая кодировка в пути — берём как есть
	}
	const parts = [path, ...parsed.searchParams.values()];
	for (const part of parts)
		for (const token of part.toLowerCase().split(/[^a-z0-9]+/)) {
			if (
				token === "en" ||
				token === "ru" ||
				token === "uk" ||
				Object.hasOwn(LANG_NAMES, token)
			)
				return normalizeLang(token);
		}
	return null;
}

const count = (text: string, re: RegExp) => text.match(re)?.length ?? 0;

/** Язык по тексту первых реплик: `en`, `ru`, `uk` или `null` (испанский, французский, пусто). */
export function langFromText(cues: readonly Cue[]): string | null {
	const sample = cues
		.slice(0, TEXT_SAMPLE)
		.map((cue) => cue.text)
		.join("\n");
	const latin = count(sample, /\p{Script=Latin}/gu);
	const cyrillic = count(sample, /\p{Script=Cyrillic}/gu);
	const letters = latin + cyrillic;
	if (!letters) return null;
	if (cyrillic / letters > 0.5)
		return count(sample, /[іїєґІЇЄҐ]/gu) / cyrillic >= UK_MIN ? "uk" : "ru";
	if (latin / letters < LATIN_MIN) return null;
	const tokens = tokenize(sample);
	if (!tokens.length) return null;
	const known = tokens.filter(
		(token) => functionWord(dictKey(token.text)) !== undefined,
	).length;
	return known / tokens.length >= FUNCTION_MIN ? "en" : null;
}

const SOUND_MARK = /\[[^\]]+\]|\([^)]+\)|♪|^[A-Z][A-Z0-9 .'-]*:\s/m;

/** Доля реплик с пометками SDH: `[door creaks]`, `(laughs)`, `♪`, `JOEY:`. */
export function sdhShare(cues: readonly Cue[]): number {
	if (!cues.length) return 0;
	return cues.filter((cue) => SOUND_MARK.test(cue.text)).length / cues.length;
}

/** Слово «commentary» в первых репликах — дорожка комментария режиссёра или оператора. */
export function mentionsCommentary(cues: readonly Cue[]): boolean {
	return cues
		.slice(0, COMMENTARY_SCAN)
		.some((cue) => /\bcommentary\b/i.test(cue.text));
}

/**
 * Доля реплик меньшей дорожки, у которых в большей есть реплика с тем же началом: ближайшая по началу,
 * после вычета медианного сдвига, в окне ±250 мс. Перевод диалога даёт почти 1, комментарий — малую долю.
 */
export function timingMatch(a: readonly Cue[], b: readonly Cue[]): number {
	const [small, big] = a.length <= b.length ? [a, b] : [b, a];
	if (!small.length || !big.length) return 0;
	const diffs = small.map(
		(cue) => nearestStart(big, cue.startMs) - cue.startMs,
	);
	const sorted = [...diffs].sort((x, y) => x - y);
	const offset = sorted[Math.floor(sorted.length / 2)] ?? 0;
	return (
		diffs.filter((d) => Math.abs(d - offset) <= MATCH_WINDOW_MS).length /
		diffs.length
	);
}

// Начало ближайшей реплики к `ms`; реплики отсортированы по началу.
function nearestStart(cues: readonly Cue[], ms: number): number {
	let lo = 0;
	let hi = cues.length - 1;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if ((cues[mid]?.startMs ?? 0) < ms) lo = mid + 1;
		else hi = mid;
	}
	const after = cues[lo]?.startMs ?? ms;
	const before = cues[Math.max(0, lo - 1)]?.startMs ?? after;
	return Math.abs(after - ms) <= Math.abs(before - ms) ? after : before;
}

function detectLang(
	candidate: TrackCandidate,
	fromLabel: string | null,
): { lang: string | null; langBy: LangSource | null } {
	const steps: [LangSource, string | null][] = [
		["srclang", normalizeLang(candidate.srclang)],
		["file", normalizeLang(candidate.fileLang ?? "")],
		["label", fromLabel],
		["url", langFromUrl(candidate.url)],
		["text", langFromText(candidate.cues)],
	];
	for (const [langBy, lang] of steps) if (lang) return { lang, langBy };
	return { lang: null, langBy: null };
}

/** Разбор каждой дорожки: язык, вид, комментарий, покрытие видео и причина отказа. */
export function judgeTracks(
	candidates: readonly TrackCandidate[],
	durationMs: number,
): TrackVerdict[] {
	const base = candidates.map((candidate) => {
		const info = labelInfo(candidate.label);
		return {
			candidate,
			info,
			...detectLang(candidate, info.lang),
		};
	});
	// С чем сравнивать английские: другие языки, не форсированные, достаточно длинные.
	const comparable = base.filter(
		(b) =>
			b.lang !== null &&
			b.lang !== "en" &&
			b.info.variant !== "forced" &&
			b.candidate.cues.length >= COMPARE_MIN_CUES,
	);
	return base.map(({ candidate, info, lang, langBy }) => {
		const { cues } = candidate;
		const endMs = cues.reduce((max, cue) => Math.max(max, cue.endMs), 0);
		const covers = coversVideo(endMs, durationMs);
		const diverges =
			lang === "en" &&
			comparable.length > 0 &&
			Math.max(...comparable.map((c) => timingMatch(cues, c.candidate.cues))) <
				MATCH_MIN;
		const commentary = info.commentary || mentionsCommentary(cues) || diverges;
		const reject: Reject | null = !cues.length
			? "empty"
			: lang !== "en"
				? "not-en"
				: info.variant === "forced"
					? "forced"
					: commentary
						? "commentary"
						: !covers
							? "short"
							: null;
		return {
			id: candidate.id,
			lang,
			langBy,
			variant: info.variant,
			commentary,
			sdhShare: sdhShare(cues),
			endMs,
			covers,
			reject,
		};
	});
}

/**
 * Английская дорожка для просмотра: из подходящих — не SDH по подписи, потом без пометок звуков,
 * потом с большим числом реплик, потом первая. `id: null` — подходящей нет (панель предложит свой файл).
 */
export function pickEnglishTrack(
	candidates: readonly TrackCandidate[],
	durationMs: number,
): { id: string | null; verdicts: TrackVerdict[] } {
	const verdicts = judgeTracks(candidates, durationMs);
	const size = new Map(candidates.map((c) => [c.id, c.cues.length]));
	const best = verdicts
		.map((verdict, index) => ({ verdict, index }))
		.filter(({ verdict }) => verdict.reject === null)
		.sort(
			(a, b) =>
				Number(a.verdict.variant === "sdh") -
					Number(b.verdict.variant === "sdh") ||
				Number(a.verdict.sdhShare >= SDH_SHARE) -
					Number(b.verdict.sdhShare >= SDH_SHARE) ||
				(size.get(b.verdict.id) ?? 0) - (size.get(a.verdict.id) ?? 0) ||
				a.index - b.index,
		)[0];
	return { id: best?.verdict.id ?? null, verdicts };
}

/** Вид дорожки для кэша: SDH — как `cc` (SPEC F1), остальное — написанное людьми. */
export const webTrackKind = (verdict: TrackVerdict): TrackKind =>
	verdict.variant === "sdh" || verdict.sdhShare >= SDH_SHARE ? "cc" : "human";
