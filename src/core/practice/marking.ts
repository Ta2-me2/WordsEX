import { tokenize } from "../cues";
import type { LangCode } from "../languages";

// Проверка диктанта (F16): порт DictationCheck из Words плюс допуски песен (DECISIONS п. 249).
// Допуски песен — числа словами, `'cause`, `ok`, `lovin'` — английские (Я8a): у других языков
// верно только то же слово, без регистра, пунктуации и апострофа; диакритика — «почти».
// Японский, китайский, тайский (Я9c, DECISIONS п. 291): сравнение по знакам — кана вместо иероглифов
// неверна; знаки при буквах (дакутэн, тоны, матры) считаются, без них — «почти».

export type Mark = "right" | "almost" | "wrong" | "missing";

/** `index` — номер слова фразы. */
export interface MarkedWord {
	index: number;
	expected: string;
	typed: string;
	mark: Mark;
}

/** `words` — только спрошенные слова, `extra` — написанные после конца фразы. */
export interface Result {
	words: MarkedWord[];
	extra: string[];
}

export type Hint = "firstLetter" | "length" | "none";

/** Клетка и что в неё положить; номер клетки — номер слова фразы. */
export interface Fill {
	index: number;
	text: string;
}

/** Слова фразы — те же, что у попапа: номера обязаны совпасть. */
export const wordsOf = (text: string): string[] =>
	tokenize(text).map((token) => token.text);

/**
 * Вид слова для сравнения: регистр, пунктуация и апостроф не важны. NFKC — цифры и латиница полной
 * ширины равны обычным (`１２３` = 123). Знаки при буквах (`\p{M}`: тайские огласовки и тоны,
 * матры хинди) — часть слова (Я9c): без них ответ «почти», а не «верно».
 */
export function compared(word: string): string {
	const letters = word
		.normalize("NFKC")
		.toLowerCase()
		.match(/[\p{L}\p{N}\p{M}]/gu);
	return letters?.join("") ?? "";
}

const DROPPED: Record<string, string> = {
	ß: "s",
	æ: "ae",
	ø: "o",
	å: "a",
	ł: "l",
	đ: "d",
};
const SPELLED: Record<string, string> = {
	ß: "ss",
	ä: "ae",
	ö: "oe",
	ü: "ue",
	æ: "ae",
	ø: "oe",
	å: "aa",
};

const folded = (word: string, table: Record<string, string>) =>
	Array.from(word, (letter) => table[letter] ?? letter)
		.join("")
		.normalize("NFD")
		.replace(/\p{M}/gu, "");

/** Как слово пишут без нужной раскладки: знак опущен (`Bar`) или буква расписана (`Baer`). */
export function looseForms(word: string): Set<string> {
	const plain = compared(word);
	return new Set([folded(plain, DROPPED), folded(plain, SPELLED)]);
}

const meet = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
	[...a].some((form) => form !== "" && b.has(form));

const list = (text: string) => text.split(" ");
const ONES = list(
	"zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen",
);
const TENS = list("twenty thirty forty fifty sixty seventy eighty ninety");
const ORDINALS = list(
	"zeroth first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth",
);

function ordinalDigits(n: number): string {
	const teen = n >= 11 && n <= 13;
	const ending = teen ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
	return `${n}${ending}`;
}

function numberNames(): Map<string, string> {
	const names = new Map<string, string>([
		["hundred", "100"],
		["one hundred", "100"],
		["thousand", "1000"],
		["one thousand", "1000"],
	]);
	for (let n = 0; n < 100; n++) {
		const ten = TENS[Math.floor(n / 10) - 2];
		const one = n % 10;
		const tail = one ? ` ${ONES[one]}` : "";
		names.set(ten ? `${ten}${tail}` : (ONES[n] ?? ""), String(n));
		if (n < 1 || n > 31) continue;
		const ordinal = !ten
			? (ORDINALS[n] ?? "")
			: one
				? `${ten} ${ORDINALS[one]}`
				: `${ten.slice(0, -1)}ieth`;
		names.set(ordinal, ordinalDigits(n));
	}
	return names;
}

const NUMBERS = numberNames();
const SYNONYMS = new Map([
	["cause", "because"],
	["okay", "ok"],
]);

function canonical(word: string, lang: LangCode): Set<string> {
	const plain = compared(word);
	if (lang !== "en") return new Set([plain]);
	const lower = word.toLowerCase().trim();
	const forms = new Set([plain]);
	if (/in['’]$/.test(lower)) forms.add(`${plain}g`);
	const synonym = SYNONYMS.get(plain);
	if (synonym) forms.add(synonym);
	const digits = NUMBERS.get(lower.replace(/[\s-]+/g, " ").trim());
	if (digits) forms.add(digits);
	return forms;
}

// Гласная в основе отличает lovin/loving от thin/thing и win/wing.
const droppedG = (short: string, long: string) =>
	long === `${short}g` && /[aeiouy].*in$/.test(short);

/** Одно и то же слово с допусками песен; у неанглийского — только само слово. */
export function sameWord(a: string, b: string, lang: LangCode = "en"): boolean {
	const x = compared(a);
	const y = compared(b);
	if (x !== "" && x === y) return true;
	if (lang !== "en") return false;
	return (
		meet(canonical(a, lang), canonical(b, lang)) ||
		droppedG(x, y) ||
		droppedG(y, x)
	);
}

const closeTo = (a: string, b: string) => meet(looseForms(a), looseForms(b));

/**
 * Проверка клеток. Пустая клетка держит место: следующие слова не считаются сдвинутыми.
 * Клетка неспрошенного слова в проверке не участвует.
 */
export function markAnswer(
	words: readonly string[],
	asked: readonly number[],
	boxes: readonly string[],
	/** Язык фразы (Я8a); нет — английский. */
	lang: LangCode = "en",
): Result {
	const given: string[] = [];
	for (const index of asked) {
		const box = (boxes[index] ?? "").trim();
		const expected = words[asked[given.length] ?? -1];
		// Клетка подошла целиком: `twenty one` против `21` — один ответ, а не два слова.
		if (
			expected !== undefined &&
			(sameWord(box, expected, lang) || closeTo(box, expected))
		) {
			given.push(box);
			continue;
		}
		const parts = wordsOf(box);
		given.push(...(parts.length ? parts : [""]));
	}
	const marked = asked.map((index, k): MarkedWord => {
		const expected = words[index] ?? "";
		const typed = given[k] ?? "";
		const mark: Mark = !typed
			? "missing"
			: sameWord(typed, expected, lang)
				? "right"
				: closeTo(typed, expected)
					? "almost"
					: "wrong";
		return { index, expected, typed, mark };
	});
	return { words: marked, extra: given.slice(asked.length).filter(Boolean) };
}

export const isFaulty = (word: MarkedWord): boolean =>
	word.mark === "wrong" || word.mark === "missing";

export const mistakes = (result: Result): number =>
	result.words.filter(isFaulty).length + result.extra.length;

export const isRight = (result: Result): boolean => mistakes(result) === 0;

export const isPerfect = (result: Result): boolean =>
	isRight(result) && !result.words.some((word) => word.mark === "almost");

/** Доля спрошенных слов, которые дошли. */
export function accuracy(result: Result): number {
	const total = result.words.length;
	return total ? result.words.filter((w) => !isFaulty(w)).length / total : 0;
}

/** Подсказка под клеткой: `d···`, `····` или `—`. */
export function drawHint(hint: Hint, word: string): string {
	const letters = Array.from(word);
	if (!letters.length) return "";
	if (hint === "none") return "—";
	const dots = "·".repeat(letters.length);
	return hint === "length" ? dots : `${letters[0]}${dots.slice(1)}`;
}

const firstFault = (
	words: readonly string[],
	asked: readonly number[],
	boxes: readonly string[],
	lang: LangCode,
) => markAnswer(words, asked, boxes, lang).words.find(isFaulty);

/** «A Letter»: ещё одна буква первого неверного слова; верное начало остаётся. */
export function giveLetter(
	words: readonly string[],
	asked: readonly number[],
	boxes: readonly string[],
	lang: LangCode = "en",
): Fill | null {
	const fault = firstFault(words, asked, boxes, lang);
	if (!fault) return null;
	const typed = Array.from(compared(boxes[fault.index] ?? ""));
	const wanted = Array.from(compared(fault.expected));
	let n = 0;
	while (n < wanted.length && typed[n] === wanted[n]) n++;
	// Апостроф буквой не считается: иначе подсказка ушла бы на него.
	let text = "";
	let letters = 0;
	for (const symbol of Array.from(fault.expected)) {
		text += symbol;
		if (compared(symbol)) letters++;
		if (letters > n) break;
	}
	return { index: fault.index, text };
}

/** «A Word»: первое неверное слово целиком. */
export function giveWord(
	words: readonly string[],
	asked: readonly number[],
	boxes: readonly string[],
	lang: LangCode = "en",
): Fill | null {
	const fault = firstFault(words, asked, boxes, lang);
	return fault ? { index: fault.index, text: fault.expected } : null;
}
