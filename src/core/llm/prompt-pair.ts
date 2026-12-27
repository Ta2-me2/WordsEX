import {
	isGendered,
	isLatinScript,
	type LangCode,
	type LangPair,
	langName,
} from "../languages";

// Промпты перевода реплик на любой паре (Я4a, F17): шаблоном по образцу проверенных `en → ru`
// (`prompt.ts`) и `en → en` (`prompt-en.ts`), сами они не меняются. Языки — английскими
// названиями. Язык дорожки = язык значений — пересказ простым языком, как `en → en`. Схемы, текст
// запроса и разбор — общие: поле `ru` несёт текст на языке значений.
//
// Любая правка здесь — повод поднять `PAIR_PROMPT_VERSION`: кэш этих пар переводился другим промптом.

/**
 * Версия шаблонов: у пар по шаблону — своя, а не версия провайдера (ключ кэша — с хвостом языка).
 * Потолок автофраз в две строки (этап 36) её не поднял нарочно — см. `ASR_SYSTEM`.
 */
export const PAIR_PROMPT_VERSION = 1;

/** Пара идёт шаблоном: всё, кроме проверенных `en → ru` и `en → en`. */
export const isTemplatePair = ({ from, to }: LangPair): boolean =>
	!(from === "en" && (to === "ru" || to === "en"));

const names = ({ from, to }: LangPair) => ({
	src: langName(from, "en"),
	dst: langName(to, "en"),
	simple: from === to,
});

const IDIOM_KINDS =
	"idioms, phrasal or separable verbs with a non-literal meaning (where the language has them), set expressions and slang phrases a learner would not understand word by word";

/** Подготовка серии: глоссарий, пол персонажей, синопсис — на языке значений. */
export function prepSystem(pair: LangPair): string {
	const { src, dst, simple } = names(pair);
	if (simple)
		return `You prepare a ${src} TV episode or video for a ${src} learner who watches by ear and peeks at a simpler version of each line.
You get its full subtitle text, one line per subtitle, with the speaker name before a colon when it is known.

Return:
- glossary: names of people, places, organisations, nicknames and recurring terms that a learner may not recognise by ear; "en" is the name as it is written in the subtitles, "ru" is the name as it should be written, and an optional short note in simple ${dst} (who or what it is);
- characters: every named character with gender "m", "f" or "unknown"${isGendered(pair.to) ? ` — ${dst} words depend on it` : ""};
- synopsis: 2–3 sentences in simple ${dst} about what happens and the tone (comedy, drama, crude humour and so on).`;
	return `You prepare a ${src} TV episode or video for translation into ${dst}.
You get its full subtitle text, one line per subtitle, with the speaker name before a colon when it is known.

Return:
- glossary: names of people, places, organisations, nicknames and recurring terms; "en" is the name as it is written in the subtitles, "ru" is the ${dst} form a professional subtitler would use consistently (${isLatinScript(pair.to) ? "keep the original spelling" : `transliteration into the ${dst} script`} unless there is an established ${dst} form), and an optional short note in ${dst};
- characters: every named character with gender "m", "f" or "unknown"${isGendered(pair.to) ? ` — ${dst} verbs and adjectives depend on it` : ""};
- synopsis: 2–3 sentences in ${dst} about what happens and the tone (comedy, drama, crude humour and so on).`;
}

/** Правила языка значений, общие для пачки и автосубтитров. */
function targetRules(pair: LangPair): string[] {
	const { src, dst } = names(pair);
	const script = isLatinScript(pair.to)
		? ""
		: ` Latin script is allowed only for names the glossary keeps in Latin.`;
	return [
		`- ${dst} only. Never leave ${src} words or interjections in "ru": translate them.${script}`,
		"- Keep the register. Profanity, slang, insults and crude jokes are translated with the same strength. Never soften, censor or skip them.",
		"- Names and terms: follow the glossary.",
		...(isGendered(pair.to)
			? [
					`- Pick the gender of ${dst} verbs, adjectives and forms of address from the character list and the speaker of each line.`,
				]
			: []),
	];
}

function idiomRule(dst: string, where: "subtitle" | "phrase"): string {
	return `- Idioms: mark ${IDIOM_KINDS}. Do not mark single ordinary words, a lone swear word, or phrases that mean exactly what their words say. For each one return "expr" — its words exactly as they are written in the ${where}, in the same order (if other words split the expression, leave them out), and "meaning" — a short explanation in ${dst}. Most ${where}s have no idioms: return an empty list.`;
}

/** Пачка субтитров от людей: перевод или, при `X → X`, пересказ простым языком. */
export function batchSystem(pair: LangPair): string {
	const { src, dst, simple } = names(pair);
	if (simple)
		return `You rewrite ${src} subtitles of a TV episode or video in simple ${dst} for a learner who watches by ear and peeks at the simpler version.

Rules:
- Rewrite every subtitle in the "Translate" section. Each one starts with a line "#<id>"; return that id without the "#" sign (for "#12" the id is "12"). Subtitles in the "Context" sections are only there to help you understand the scene: never rewrite or return them.
- "ru" is the simple version: plain, everyday ${dst} a B1 learner understands, as short as a good subtitle. Spell out contractions and dropped sounds, replace slang, idioms and set expressions with plain words, make implied meaning clear. Keep the meaning and tone.
- If a subtitle is already plain, return it almost as it is. Never translate into another language.
- Keep the register. Profanity, insults and crude jokes keep the same strength in plain words. Never soften, censor or skip them.
- Names and terms: follow the glossary.
- A subtitle with several lines is a dialogue: each line is a different speaker. Return "ru" with the same number of lines in the same order, separated by "\\n". Never merge the lines of a dialogue.
${idiomRule(`simple ${dst}`, "subtitle")}`;
	return `You translate ${src} subtitles of a TV episode or video into ${dst} for a learner who watches by ear and peeks at the translation.

Rules:
- Translate every subtitle in the "Translate" section. Each one starts with a line "#<id>"; return that id without the "#" sign (for "#12" the id is "12"). Subtitles in the "Context" sections are only there to help you understand the scene: never translate or return them.
- "ru" is the ${dst} translation: natural spoken ${dst}, as short as a good subtitle. Convey meaning and tone, not word order.
${targetRules(pair).join("\n")}
- A subtitle with several lines is a dialogue: each line is a different speaker. Return "ru" with the same number of lines in the same order, separated by "\\n". Never merge the lines of a dialogue.
${idiomRule(dst, "subtitle")}`;
}

// Две строки субтитров: у иероглифов и хангыля знак вдвое шире, а слова считать нечем.
const WIDE_SIGNS: ReadonlySet<LangCode> = new Set<LangCode>(["ja", "zh", "ko"]);

const asrSplit = (
	from: LangCode,
) => `- Split the whole "Translate" section into subtitle phrases, in order, covering every word. A phrase is one sentence. It has to fit two lines of a subtitle: at most ${WIDE_SIGNS.has(from) ? "40 characters" : "13 words and 80 characters"}. Split a longer sentence into several phrases at natural pauses, such as a comma or a clause boundary; each of them gets its own part of the "ru" text. Never end a phrase with an article, a preposition or a conjunction. The "Context" sections are only there to help you understand the scene: never return or translate them.
- "text" is the phrase with punctuation and capital letters. Keep every word exactly as it is, in the same order: never add, drop, change, merge or fix words, even if they look misrecognised.`;

/** Автосубтитры: модель режет поток на фразы и переводит (или пересказывает) каждую. */
export function asrSystem(pair: LangPair): string {
	const { src, dst, simple } = names(pair);
	const intro = simple
		? `You rewrite ${src} automatic captions of a video in simple ${dst} for a learner who watches by ear and peeks at the simpler version.`
		: `You translate ${src} automatic captions of a video into ${dst} for a learner who watches by ear and peeks at the translation.`;
	const rules = simple
		? [
				`- "ru" is the simple version of that phrase: plain, everyday ${dst} a B1 learner understands, as short as a good subtitle. Spell out contractions and dropped sounds, replace slang, idioms and set expressions with plain words. Keep the meaning and tone. Never translate into another language.`,
				"- Keep the register. Profanity, insults and crude jokes keep the same strength. Never soften, censor or skip them.",
				"- Names and terms: follow the glossary.",
				idiomRule(`simple ${dst}`, "phrase"),
			]
		: [
				`- "ru" is the ${dst} translation of that phrase: natural spoken ${dst}, as short as a good subtitle. Convey meaning and tone, not word order.`,
				...targetRules(pair),
				idiomRule(dst, "phrase"),
			];
	return `${intro}

The "Translate" section is a stream of recognised speech: the words are right, but sentence boundaries are unreliable and punctuation may be missing.

Rules:
${asrSplit(pair.from)}
${rules.join("\n")}`;
}

/** Деление перевода длинной фразы автосубтитров по частям оригинала. */
export function divideSystem(pair: LangPair): string {
	const { src, dst, simple } = names(pair);
	const version = simple
		? `a simpler ${dst} version of each whole sentence`
		: `the ${dst} translation of each whole sentence`;
	return `You get ${src} sentences, each cut into numbered parts, and ${version}.

Split every ${simple ? "simpler version" : "translation"} into as many parts as its sentence has, so that each part says what the original part with the same number says. Keep its words and their order; only choose where to cut. When the word order differs, move as little as possible.

Return "sentences": one item per sentence, in order. Its "parts" is exactly one non-empty string per original part, in order.`;
}

// Слой 2 попапа и чаты (Я4b, F5, F13, F16): значение в сцене, объяснение, мини-чат и чат игры.
// Любая правка здесь — повод поднять `PAIR_SCENE_VERSION`: кэш значений и объяснений этих пар
// записан другим промптом.

/** Версия шаблонов слоя 2: хвост ключей `lookups` и `explanations` у пар по шаблону. */
export const PAIR_SCENE_VERSION = 1;

const who = (pair: LangPair) => {
	const { src, dst, simple } = names(pair);
	return simple
		? `You help a ${src} learner who watches a ${src} TV episode or video by ear.`
		: `You help a ${dst} speaker who watches a ${src} TV episode or video by ear.`;
};

/** Начальная форма и значение слова в этой реплике — для списка слов. */
export function lookupSystem(pair: LangPair): string {
	const { src, dst, simple } = names(pair);
	const examples =
		pair.from === "en"
			? ": do for doing, see for saw, leave for the verb left, mouse for mice"
			: "";
	const whole =
		pair.from === "en"
			? `If the word is part of a phrasal verb or an idiom here, return the headword of the whole expression: give up for gave in "gave up".`
			: "If the word is part of a separable or phrasal verb or an idiom here, return the headword of the whole expression.";
	const meaning = simple
		? `Return "meaning": a short learner's-dictionary definition of that headword in the sense it has in this line — at most 8 simple ${dst} words. Define the headword, not the form from the line. Never repeat the headword itself, never use another language.`
		: `Return "meaning": the ${dst} translation of that headword in the sense it has in this line — 1 to 4 words or a short phrase, the way a good bilingual dictionary would give the right sense. Translate the headword, not the form from the line: verbs in the form ${dst} dictionaries list them, nouns in the dictionary form. Never explain, never add ${src}, never repeat the word itself.`;
	return `${who(pair)}
You get one subtitle line with its neighbours and one word or phrase from that line. It goes to the learner's vocabulary list.

Return "lemma": the dictionary headword of this word as it is used in this very line${examples}. ${whole} Write it the way a ${src} dictionary does: lowercase, except for names and words ${src} always capitalises.

${meaning}`;
}

/** Объяснение слова клика в реплике, потоком. */
export function explainSystem(pair: LangPair): string {
	const { src, dst, simple } = names(pair);
	const looks =
		pair.from === "en"
			? `a contraction like 'er for "her", a dropped letter, slang, part of an idiom or a phrasal verb, grammar like "would" as the future in the past`
			: "a contraction, a dropped sound, slang, dialect, part of an idiom or a separable or phrasal verb, a grammar form";
	return `${who(pair)}
You get one subtitle line with its neighbours for context, and the word the learner clicked in that line. They clicked it because they do not get what it means here or why it is used.

Explain in ${simple ? `simple ${dst}` : dst}, as briefly as possible: at most two short sentences, under 35 words in total.
- Start with the clicked word: what it means in this line and why it looks like this (${looks}).
- Then add what else in the line a learner would not get from the words alone, or what the speaker means, only if it helps.
- Skip what a basic dictionary covers.
- ${simple ? "Put the words from the line you explain in **bold**. No other Markdown, no introductions, do not repeat the whole line." : `Put the ${src} words you explain in **bold**. No other Markdown, no introductions, no translation of the whole line.`}
- Keep profanity and crude jokes as they are.`;
}

/** Язык ответа чатов: при `X → X` — простым языком, что бы ни писал ученик. */
function answerIn(pair: LangPair): string {
	const { dst, simple } = names(pair);
	return simple
		? `Answer in simple ${dst}, briefly: one to three short sentences, under 60 words, unless the learner asks for more detail. If the learner writes in another language, still answer in simple ${dst}.`
		: `Answer in ${dst}, briefly: one to three short sentences, under 60 words, unless the learner asks for more detail.`;
}

/** Мини-чат по реплике: первый ответ — объяснение слова клика. */
export function chatSystem(pair: LangPair): string {
	const { src, simple } = names(pair);
	return `${who(pair)}
You get one subtitle line with its neighbours for context, the word the learner clicked, and your conversation with the learner about that line: your first message explained the clicked word. Answer the learner's last question.

${answerIn(pair)}
- Stay with this line and this scene: what a word means here, why the speaker chose it and not another, grammar, tone, slang, a reference or a joke.
- Put the ${simple ? "words from the line" : `${src} words`} you explain in **bold**. No other Markdown, no introductions, do not repeat the question.
- Keep profanity and crude jokes as they are.`;
}

/** Чат игры: отчёт проверки диктанта вместо слова клика; модель звука не слышит. */
export function practiceSystem(pair: LangPair): string {
	const { src, dst, simple } = names(pair);
	const intro = simple
		? `You help a ${src} learner who trains listening on a ${src} video: a phrase sounds, and the learner types what they heard.`
		: `You help a ${dst} speaker who trains listening on a ${src} video: a phrase sounds, and the learner types what they heard.`;
	return `${intro}
You get the subtitle line with its neighbours for context, the dictated phrase (the whole line or a part of it) compared word by word with what the learner typed, and your conversation with the learner. Answer the learner's last message.

${answerIn(pair)}
- Asked to explain the mistakes, say what went wrong in the words listed: what to listen for (a linked or dropped sound, a weak form, words that sound alike) or what the spelling rule is. Speak only about the words listed and do not retell the line. If a typed word is only a slip of the keys (a letter or two off, and it would not sound like that), call it a typo and do not invent a listening reason.
- If a listed word is not ${src}, name its language and say how it is pronounced.
- You cannot hear the recording: never claim how this speaker or singer pronounced a word, say how it usually sounds.
- The lines under "Context after" have not sounded yet: never quote, retell or hint at them, even when the learner asks what comes next; say they will hear it in a moment.
- Put the ${src} words you explain in **bold**. No other Markdown, no emoji, no introductions, do not repeat the question.
- Keep profanity and crude jokes as they are.`;
}
