import { type Cue, tokenize } from "./cues";
import {
	candidates,
	contraction,
	type DictReader,
	dictKey,
} from "./dictionary";

// Чистка OCR-ошибок английских дорожек (этап Л2): Alloha берёт субтитры из распознанных картинок,
// и `I` в них путается с `l` (`lt was`, `l know`, `pIease`, `WiII`, `SIim`). Правим только то, что
// после правки есть в словаре: словарь — страховка от порчи настоящих слов (`McIntosh`, `lol`).

// Строчная `l` на месте `I`, независимо от словаря: ни одно настоящее слово так не пишется.
const ALWAYS = new Set(["l", "l'm", "l'll", "l've", "l'd", "lt", "lt's"]);

/**
 * `I` внутри слова → `l`, если рядом строчная буква (`pIease` → `please`, `WiII` → `Will`,
 * `SIim` → `Slim`). Слово без строчных букв (`BIG`) и без такой замены — `null`.
 */
export function innerVariant(token: string): string | null {
	if (!/\p{Ll}/u.test(token)) return null;
	const chars = [...token];
	let changed = false;
	for (let i = 1; i < chars.length; i++) {
		if (chars[i] !== "I") continue;
		const prev = chars[i - 1] ?? "";
		const next = chars[i + 1] ?? "";
		if (/\p{Ll}/u.test(prev) || /\p{Ll}/u.test(next)) {
			chars[i] = "l";
			changed = true;
		}
	}
	return changed ? chars.join("") : null;
}

/** Слово есть в словаре: само, его формы или (для стяжения) его начало. */
export async function isKnownWord(
	reader: DictReader,
	word: string,
): Promise<boolean> {
	const has = async (w: string) =>
		Boolean((await reader.entries([w]))[0]) ||
		(await reader.lemmasOfForm(w)).length > 0;
	for (const candidate of candidates(word))
		if (await has(candidate)) return true;
	const head = contraction(dictKey(word))?.[0];
	return head ? has(head) : false;
}

/**
 * Исправление одного слова или `null`. Порядок: `lt`, `l`, `l'm` и т. п. — всегда; `I` внутри слова —
 * если исправленное слово известно (исходное не проверяем: словарь не различает регистр, и `pIease` для него
 * уже `please`); `l` в начале слова вместо `I` — если слово неизвестно, а исправленное известно.
 */
export async function fixOcrToken(
	token: string,
	isKnown: (word: string) => Promise<boolean>,
): Promise<string | null> {
	if (token.startsWith("l") && ALWAYS.has(dictKey(token)))
		return `I${token.slice(1)}`;
	const inner = innerVariant(token);
	if (inner && (await isKnown(inner))) return inner;
	if (token.startsWith("l") && token.length >= 2 && !(await isKnown(token))) {
		const lead = `I${(inner ?? token).slice(1)}`;
		if (await isKnown(lead)) return lead;
	}
	return null;
}

/** Чистка реплик английской дорожки; `id`, время и `speakers` не меняются. */
export async function fixOcr(
	cues: readonly Cue[],
	reader: DictReader,
): Promise<Cue[]> {
	const known = new Map<string, Promise<boolean>>();
	const isKnown = (word: string) => {
		let answer = known.get(word);
		if (!answer) {
			answer = isKnownWord(reader, word);
			known.set(word, answer);
		}
		return answer;
	};
	const fixes = new Map<string, string | null>();
	const out: Cue[] = [];
	for (const cue of cues) {
		let text = cue.text;
		const tokens = tokenize(cue.text);
		for (let i = tokens.length - 1; i >= 0; i--) {
			const token = tokens[i];
			if (!token) continue;
			if (!fixes.has(token.text))
				fixes.set(token.text, await fixOcrToken(token.text, isKnown));
			const fixed = fixes.get(token.text);
			if (fixed)
				text = text.slice(0, token.start) + fixed + text.slice(token.end);
		}
		out.push(text === cue.text ? cue : { ...cue, text });
	}
	return out;
}
