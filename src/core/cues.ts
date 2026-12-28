// Субтитр — шаг навигации (F1). Для субтитров от людей id — порядковый номер в файле: очистка его не меняет.
export interface Cue {
	id: string;
	startMs: number;
	endMs: number;
	/** Строки через `\n`. После очистки строка — одна реплика диалога, без тире и пометок. */
	text: string;
	/** Говорящий каждой строки `text`; нет поля — ни одного говорящего не нашли. */
	speakers?: (string | null)[];
}

/** Текст из парсера: пробелы внутри строки сжаты, пустые строки убраны. */
export function normalizeLines(text: string): string {
	return text
		.split("\n")
		.map((line) => line.replace(/\s+/g, " ").trim())
		.filter(Boolean)
		.join("\n");
}

/** Слово реплики (F5): номер `i` общий для промпта, оверлея и попапа; `start`/`end` — смещения в тексте. */
export interface Token {
	i: number;
	text: string;
	start: number;
	end: number;
}

// Слово: буквы, цифры и знаки при буквах (тайские огласовки, матры хинди, огласовки иврита — Я9),
// внутри — апостроф или дефис (don't, know-it-all), между цифрами — . : , (10:15, 3.5).
const WORD =
	/[\p{L}\p{N}\p{M}]+(?:(?:['’-]|(?<=\p{N})[.:,](?=\p{N}))[\p{L}\p{N}\p{M}]+)*/gu;
// Слова с отброшенным началом: апостроф перед ними — часть слова, а не кавычка.
const ELIDED = new Set([
	"em",
	"cause",
	"til",
	"bout",
	"round",
	"n",
	"cos",
	"kay",
]);
const APOSTROPHE = /['’]/;
const LETTER = /[\p{L}\p{N}\p{M}]/u;

// Письмо без пробелов (Я9): иероглифы, кана, тайский. Такой кусок делит `Intl.Segmenter` — он делит
// одинаково при любом локале, поэтому язык реплики не нужен.
const UNSPACED =
	/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const HIRAGANA = /^[\p{Script=Hiragana}ー]+$/u;
const KANJI = /^\p{Script=Han}+$/u;
const KATAKANA = /^[\p{Script=Katakana}ー]+$/u;
// Японские частицы: стоят отдельным словом, к ним хвосты не липнут (DECISIONS п. 289).
const PARTICLES = new Set(
	"は が を に へ と も の ね よ や わ ぞ さ から まで より けど".split(" "),
);
// Самостоятельные слова хираганой (Я9b): не липнут к соседу и сами хвостов не берут —
// иначе «どうしてそんなこと» — одно слово. Обращение и приветствия (Я10a, Н9) — иначе
// «みなさんこんにちは» без запятой — одно слово; おはよう и ありがとう липнут к ございます.
const STANDALONE = new Set(
	"こと もの ところ とき ここ そこ あそこ どこ これ それ あれ どれ この その あの どの こんな そんな あんな どんな いつ だれ なに なん どう どうして なぜ もう まだ また よく とても ちょっと すごく みんな みなさん こんにちは こんばんは さようなら".split(
		" ",
	),
);

/** Есть знаки письма без пробелов: японский, китайский, тайский (Я9). */
export const hasUnspaced = (text: string): boolean => UNSPACED.test(text);

/**
 * Разделитель слов фразы ASR у письма без пробелов — невидимый U+200B: номер токена фразы остаётся
 * номером слова потока (п. 100), а на экране нет лишних пробелов (DECISIONS п. 289).
 */
export const WORD_GAP = "\u200b";

/** Слова потока → текст фразы: пробел, а рядом с письмом без пробелов — `WORD_GAP`. */
export function joinWords(words: readonly string[]): string {
	let out = "";
	words.forEach((word, k) => {
		if (k)
			out +=
				hasUnspaced(word) || hasUnspaced(words[k - 1] ?? "") ? WORD_GAP : " ";
		out += word;
	});
	return out;
}

/** Обратно к `joinWords`: слова фразы ASR. */
export const splitWords = (text: string): string[] => text.split(/[ \u200b]/);

/** Текст для людей и файлов: без `WORD_GAP`. */
export const withoutGaps = (text: string): string =>
	text.replaceAll(WORD_GAP, "");

// Ширина знака на экране: иероглифы, кана и хангыль вдвое шире латиницы, кириллица и греческий —
// чуть шире (у Netflix 39 знаков в строке вместо 42), огласовки и `WORD_GAP` места не занимают.
const WIDE =
	/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60]/u;
const BROAD = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;
const FLAT = /[\p{M}\u200b]/u;

/** Ширина текста в знаках латиницы: по ней — сколько строк займёт фраза (этап 36). */
export function textWidth(text: string): number {
	let width = 0;
	for (const sign of text) {
		// Латиница — без проверок: на трёхчасовой дорожке знаков сотни тысяч.
		if (sign < "\u0300") width += 1;
		else if (!FLAT.test(sign))
			width += WIDE.test(sign) ? 2 : BROAD.test(sign) ? 1.08 : 1;
	}
	return width;
}

let segmenter: Intl.Segmenter | undefined;

/**
 * Слова куска без пробелов. Японские глаголы Segmenter рвёт (`飲|み|ま|した`): хирагана липнет к
 * предыдущему куску, если она не частица и не самостоятельное слово (`こと`, `そんな`), а кусок —
 * не частица, не самостоятельное слово, не катакана и не слово из нескольких иероглифов
 * (`勉強|しています`, `見|に|行きました`, `どうして|そんな|こと`).
 */
function unspacedWords(run: string): [number, number][] {
	segmenter ??= new Intl.Segmenter(undefined, { granularity: "word" });
	const out: [number, number][] = [];
	let open = false;
	for (const s of segmenter.segment(run)) {
		if (!s.isWordLike) {
			open = false;
			continue;
		}
		const start = s.index;
		const end = start + s.segment.length;
		const last = out.at(-1);
		const particle = PARTICLES.has(s.segment);
		const alone = STANDALONE.has(s.segment);
		if (
			last &&
			open &&
			last[1] === start &&
			HIRAGANA.test(s.segment) &&
			!particle &&
			!alone
		) {
			last[1] = end;
			continue;
		}
		out.push([start, end]);
		open =
			!particle &&
			!alone &&
			!KATAKANA.test(s.segment) &&
			!(KANJI.test(s.segment) && s.segment.length > 1);
	}
	return out;
}

/** Слова реплики по порядку. Тире, многоточие, ♪ и кавычки — разделители. */
export function tokenize(text: string): Token[] {
	const tokens: Token[] = [];
	for (const match of text.matchAll(WORD)) {
		if (UNSPACED.test(match[0])) {
			for (const [from, to] of unspacedWords(match[0])) {
				const start = match.index + from;
				const end = match.index + to;
				tokens.push({
					i: tokens.length,
					text: text.slice(start, end),
					start,
					end,
				});
			}
			continue;
		}
		let start = match.index;
		let end = start + match[0].length;
		const word = match[0].toLowerCase();
		// 'em, 'cause: апостроф в начале слова, а не открывающая кавычка.
		if (
			APOSTROPHE.test(text[start - 1] ?? "") &&
			!LETTER.test(text[start - 2] ?? "") &&
			ELIDED.has(word)
		)
			start--;
		// scrollin', boys': апостроф в конце слова.
		if (
			APOSTROPHE.test(text[end] ?? "") &&
			!LETTER.test(text[end + 1] ?? "") &&
			(word.endsWith("in") || word.endsWith("s"))
		)
			end++;
		tokens.push({ i: tokens.length, text: text.slice(start, end), start, end });
	}
	return tokens;
}

/** Фраза по индексу, который гарантированно есть в списке. */
export function cueAt(cues: readonly Cue[], index: number): Cue {
	const cue = cues[index];
	if (!cue) throw new RangeError(`нет фразы с индексом ${index}`);
	return cue;
}

/** Индекс фразы, которая идёт в момент `ms` (`startMs ≤ ms < endMs`), или -1. Фразы отсортированы по началу. */
export function findCueAt(cues: readonly Cue[], ms: number): number {
	const i = lastStartedAtOrBefore(cues, ms);
	return i >= 0 && ms < cueAt(cues, i).endMs ? i : -1;
}

/** Индекс последней фразы, закончившейся к моменту `ms` (`endMs ≤ ms`), или -1. */
export function lastEndedBefore(cues: readonly Cue[], ms: number): number {
	for (let i = lastStartedAtOrBefore(cues, ms); i >= 0; i--) {
		if (cueAt(cues, i).endMs <= ms) return i;
	}
	return -1;
}

/** Индекс последней фразы, начавшейся к моменту `ms` (`startMs ≤ ms`), или -1. Бинарный поиск. */
export function lastStartedAtOrBefore(
	cues: readonly Cue[],
	ms: number,
): number {
	let lo = 0;
	let hi = cues.length - 1;
	let found = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (cueAt(cues, mid).startMs <= ms) {
			found = mid;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return found;
}
