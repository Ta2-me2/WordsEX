import type { LangCode } from "../languages";
import { compared } from "./marking";
import type { Phrase } from "./phrases";

// Напевки (F16): `ooh`, `na-na` и то, что пользователь убрал сам. Слова остаются на виду, но не
// спрашиваются: ошибка правила стоит одной лишней подсказки, а номера слов не сбиваются.

/** Убранное на этом видео: слова — видом для сравнения, строки — ключом. */
export interface Muted {
	words: readonly string[];
	lines: readonly string[];
}

export const NO_MUTED: Muted = { words: [], lines: [] };

const FILLER =
	/^(?:o+h+|o{2,}|a+h+|u+h+|h+u+h+|m{2,}|h+m+|e+h+|a+y+|w+o+a+h*|w+h+o+a+h*|w+o{2,}h*|y+e+a+h+|y+a+h+|h+e+y+|l+a+|n+a+|d+a+|d+o{2,}|b+a+|h+a+|h+o{2,})$/i;
// Словом не бывает.
const SOUND =
	/^(?:o+h+|o{2,}|a+h+|u+h+|h+u+h+|m{2,}|h+m+|e+h+|w+o+a+h*|w+h+o+a+h*|w+o{2,}h*|h+o{2,})$/i;
// Слоги напева: поодиночке бывают словом (`LA`).
const SYLLABLE = /^(?:l+a+|n+a+|d+a+|d+o{2,}|b+a+)$/i;

// Напев письмом без пробелов (Я9c): один слог каны три раза и больше (`ラララ`, `ららら`),
// китайское `啦啦`. Два слога каны — слово (`ララ` в «ララ・ランド»). Segmenter обычно делит напев
// на знаки (`ラ|ラ|ラ`), поэтому считается и серия одинаковых слов из одного знака.
const CJK_SOUND =
	/^(?:([\p{Script=Hiragana}\p{Script=Katakana}])\1{2,}ー*|啦{2,})$/u;
const CJK_SYLLABLE = /^(?:[\p{Script=Hiragana}\p{Script=Katakana}]ー*|啦)$/u;

/** Номера слов в сериях одного знака каны (от трёх) или `啦` (от двух). */
function cjkRuns(plain: readonly string[]): Set<number> {
	const out = new Set<number>();
	let start = 0;
	for (let i = 1; i <= plain.length; i++) {
		const word = plain[start] ?? "";
		if (i < plain.length && plain[i] === word) continue;
		const need = word === "啦" ? 2 : 3;
		if (CJK_SYLLABLE.test(word) && i - start >= need)
			for (let k = start; k < i; k++) out.add(k);
		start = i;
	}
	return out;
}

const partsOf = (word: string) =>
	word.split(/[-'’]/).map(compared).filter(Boolean);

const isFillerWord = (word: string) =>
	partsOf(word).every((part) => FILLER.test(part));

/**
 * Одни междометия: `Oh, ooh`, `La-la-la`. Не в английском (Я8a) слог напева в одиночку —
 * слово: испанское «Da», португальское «Na».
 */
export const isFiller = (words: readonly string[], lang?: LangCode): boolean =>
	words.length > 0 &&
	(!lang || lang === "en"
		? words.every(isFillerWord)
		: soundsOf(words, lang).size === words.length);

/**
 * Номера слов, которые точно напевка. Сомнительное (`yeah`, `hey`, `la`) — только подряд.
 * Не в английском (Я8a) слог напева — только рядом с тем же слогом (`la la`): разные слоги
 * подряд там слова — испанское «da la mano», португальское «da na».
 */
export function soundsOf(
	words: readonly string[],
	lang: LangCode = "en",
): Set<number> {
	const plain = words.map(compared);
	const near = (i: number, test: (word: string) => boolean) =>
		[i - 1, i + 1].some((k) => test(plain[k] ?? ""));
	const syllables = (word: string) =>
		lang === "en"
			? (other: string) => SYLLABLE.test(other)
			: (other: string) => other === word;
	const found = cjkRuns(plain);
	plain.forEach((word, i) => {
		const chain = partsOf(words[i] ?? "").length > 1;
		const sound =
			SOUND.test(word) ||
			CJK_SOUND.test(word) ||
			(chain && isFillerWord(words[i] ?? "")) ||
			(SYLLABLE.test(word) && near(i, syllables(word))) ||
			(FILLER.test(word) && near(i, (other) => other === word));
		if (sound) found.add(i);
	});
	return found;
}

type Line = Pick<Phrase, "words" | "key" | "filler" | "lang">;

/** Номера слов, которые можно спросить. */
export function askableOf(line: Line, muted: Muted): number[] {
	const sounds = soundsOf(line.words, line.lang);
	return line.words.flatMap((word, i) =>
		sounds.has(i) || muted.words.includes(compared(word)) ? [] : [i],
	);
}

/** Строка звучит без ввода: междометие, убрана целиком или спрашивать в ней нечего. */
export function isSilent(line: Line, muted: Muted): boolean {
	if (line.filler || muted.lines.includes(line.key)) return true;
	const left = askableOf(line, muted).map((i) => line.words[i] ?? "");
	return !left.length || isFiller(left, line.lang);
}

export const addTo = (list: readonly string[], item: string): string[] =>
	list.includes(item) ? [...list] : [...list, item];
