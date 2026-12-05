import type { Cue } from "./cues";
import { LANG_CODES, type LangCode, langOfCode } from "./languages";
import { langFromText } from "./text-lang";
import { coversVideo, type TrackKind } from "./video";

// Выбор дорожки среди пойманных на любом сайте (этапы Л2, Я2b-2; SPEC F1, F15, F17). Язык берём из
// srclang, файла, подписи, адреса и текста; язык — первый изучаемый (по каталогу), у которого есть
// подходящая дорожка; из нескольких на нём — полную без пометок SDH.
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
/** `not-mine` — язык не из изучаемых или не узнан (до Я2b-2 — `not-en`). */
export type Reject = "empty" | "not-mine" | "forced" | "commentary" | "short";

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

/** Трёхбуквенные коды ISO 639-2 (оба варианта, где их два) для 31 языка Words. */
const ISO3: Record<string, LangCode> = {
	ara: "ar",
	ces: "cs",
	cze: "cs",
	dan: "da",
	deu: "de",
	ger: "de",
	ell: "el",
	gre: "el",
	eng: "en",
	spa: "es",
	fin: "fi",
	fra: "fr",
	fre: "fr",
	heb: "he",
	hin: "hi",
	hrv: "hr",
	hun: "hu",
	ind: "id",
	ita: "it",
	jpn: "ja",
	kat: "ka",
	geo: "ka",
	kaz: "kk",
	kor: "ko",
	nob: "nb",
	nor: "nb",
	nld: "nl",
	dut: "nl",
	pol: "pl",
	por: "pt",
	ron: "ro",
	rum: "ro",
	rus: "ru",
	swe: "sv",
	tha: "th",
	tur: "tr",
	ukr: "uk",
	vie: "vi",
	zho: "zh",
	chi: "zh",
};

const strip = (text: string) =>
	text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const nameIn = (ui: string) =>
	new Intl.DisplayNames([ui], { type: "language" });
const english = nameIn("en");
const russian = nameIn("ru");

/** Названия языка: английское, своё и русское (основа: «немецк…»); без диакритики. */
function namesOf(code: LangCode): { whole: string[]; stems: string[] } {
	const whole = new Set<string>();
	const add = (name: string | undefined) => {
		if (!name) return;
		const plain = strip(name);
		whole.add(plain);
		// «Norwegian Bokmål», «norsk bokmål», «Bahasa Indonesia»: отдельные слова тоже.
		const words = plain.split(/\s+/);
		if (words.length > 1)
			for (const word of words)
				if (word.length > 3 && word !== "bahasa") whole.add(word);
	};
	add(english.of(code));
	add(nameIn(code).of(code));
	const ru = strip(russian.of(code) ?? "");
	return { whole: [...whole], stems: ru.length > 4 ? [ru.slice(0, -2)] : [] };
}

/** Английское название (`english`, `german`) → код; для `normalizeLang`. */
const ENGLISH_NAMES: Record<string, LangCode> = Object.fromEntries(
	LANG_CODES.map((code) => [strip(english.of(code) ?? code), code]),
);

const LANG_NAMES: Record<string, string> = { ...ISO3, ...ENGLISH_NAMES };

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
const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const OLD_LABELS = new Set(["en", "ru", "uk"]);
// Прежние английский, русский и украинский (Л2) знают и двухбуквенный код; остальные языки —
// названия и трёхбуквенный код: «it», «de», «no» в подписи слишком часто не язык.
const OTHER_LABELS: readonly [string, RegExp][] = LANG_CODES.filter(
	(code) => !OLD_LABELS.has(code),
).map((code) => {
	const { whole, stems } = namesOf(code);
	const iso = Object.keys(ISO3).filter((key) => ISO3[key] === code);
	const parts = [...whole, ...iso, ...stems].map(
		(word) => `${escapeRe(word)}\\p{L}*`,
	);
	return [
		code,
		new RegExp(`${WORD_START}(?:${parts.join("|")})${WORD_END}`, "iu"),
	];
});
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
	...OTHER_LABELS,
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
	const plain = strip(label);
	for (const [code, re] of LABEL_LANGS) {
		const index = re.exec(OLD_LABELS.has(code) ? label : plain)?.index;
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

/**
 * Язык по метке в пути или запросе адреса (`en_344458.vtt`, `?lang=eng`, `Movie.German.srt`); хост
 * не смотрим. `wide` — ещё и двухбуквенные коды всех 31 языков: `de`, `it` в пути бывают и не языком,
 * поэтому они — после текста (Я2b-2).
 */
export function langFromUrl(url: string, wide = false): string | null {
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
				OLD_LABELS.has(token) ||
				Object.hasOwn(LANG_NAMES, token) ||
				(wide && langOfCode(token))
			)
				return normalizeLang(token);
		}
	return null;
}

export { langFromText };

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
		["url", langFromUrl(candidate.url, true)],
	];
	// Код языка Words, где он есть: `no` → `nb`, `iw` → `he`.
	for (const [langBy, lang] of steps)
		if (lang) return { lang: langOfCode(lang) ?? lang, langBy };
	return { lang: null, langBy: null };
}

/** Разбор каждой дорожки: язык, вид, комментарий, покрытие видео и причина отказа. */
export function judgeTracks(
	candidates: readonly TrackCandidate[],
	durationMs: number,
	learning: readonly LangCode[],
): TrackVerdict[] {
	const mine = (lang: string | null) =>
		lang !== null && (learning as readonly string[]).includes(lang);
	const base = candidates.map((candidate) => {
		const info = labelInfo(candidate.label);
		return {
			candidate,
			info,
			...detectLang(candidate, info.lang),
		};
	});
	// С чем сравнивать дорожки изучаемых языков: другие языки, не форсированные, достаточно длинные.
	const comparable = base.filter(
		(b) =>
			b.lang !== null &&
			b.info.variant !== "forced" &&
			b.candidate.cues.length >= COMPARE_MIN_CUES,
	);
	return base.map(({ candidate, info, lang, langBy }) => {
		const { cues } = candidate;
		const endMs = cues.reduce((max, cue) => Math.max(max, cue.endMs), 0);
		const covers = coversVideo(endMs, durationMs);
		const others = comparable.filter((c) => c.lang !== lang);
		const diverges =
			mine(lang) &&
			others.length > 0 &&
			Math.max(...others.map((c) => timingMatch(cues, c.candidate.cues))) <
				MATCH_MIN;
		const commentary = info.commentary || mentionsCommentary(cues) || diverges;
		const reject: Reject | null = !cues.length
			? "empty"
			: !mine(lang)
				? "not-mine"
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
 * Дорожка для просмотра (F17): язык — первый изучаемый по каталогу, у которого есть подходящая
 * дорожка (язык звука сайт не сообщает); на нём — не SDH по подписи, потом без пометок звуков, потом
 * с большим числом реплик, потом первая. `id: null` — подходящей нет (панель предложит свой файл).
 */
export function pickWebTrack(
	candidates: readonly TrackCandidate[],
	durationMs: number,
	learning: readonly LangCode[],
): { id: string | null; lang: LangCode | null; verdicts: TrackVerdict[] } {
	const verdicts = judgeTracks(candidates, durationMs, learning);
	const size = new Map(candidates.map((c) => [c.id, c.cues.length]));
	const fit = verdicts.filter((verdict) => verdict.reject === null);
	const lang =
		LANG_CODES.find((code) => fit.some((verdict) => verdict.lang === code)) ??
		null;
	const best = verdicts
		.map((verdict, index) => ({ verdict, index }))
		.filter(({ verdict }) => verdict.reject === null && verdict.lang === lang)
		.sort(
			(a, b) =>
				Number(a.verdict.variant === "sdh") -
					Number(b.verdict.variant === "sdh") ||
				Number(a.verdict.sdhShare >= SDH_SHARE) -
					Number(b.verdict.sdhShare >= SDH_SHARE) ||
				(size.get(b.verdict.id) ?? 0) - (size.get(a.verdict.id) ?? 0) ||
				a.index - b.index,
		)[0];
	return { id: best?.verdict.id ?? null, lang: best ? lang : null, verdicts };
}

/** Вид дорожки для кэша: SDH — как `cc` (SPEC F1), остальное — написанное людьми. */
export const webTrackKind = (verdict: TrackVerdict): TrackKind =>
	verdict.variant === "sdh" || verdict.sdhShare >= SDH_SHARE ? "cc" : "human";
