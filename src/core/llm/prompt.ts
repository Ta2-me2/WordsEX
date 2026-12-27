import { type Cue, joinWords, withoutGaps } from "../cues";
import type {
	BatchContext,
	ChatRequest,
	Prep,
	SceneRequest,
} from "../translation";

// Промпты облачного перевода (F4). Любая правка здесь, в схемах или в нумерации токенов —
// повод поднять `promptVersion` переводчика: старый кэш переводился другим промптом.

export const PREP_SYSTEM = `You prepare an English TV episode or video for translation into Russian.
You get its full subtitle text, one line per subtitle, with the speaker name before a colon when it is known.

Return:
- glossary: names of people, places, organisations, nicknames and recurring terms, each with the Russian form a professional subtitler would use consistently (Cyrillic transliteration for names unless there is an established Russian form), and an optional short note in Russian;
- characters: every named character with gender "m", "f" or "unknown" — Russian verbs and adjectives depend on it;
- synopsis: 2–3 sentences in Russian about what happens and the tone (comedy, drama, crude humour and so on).`;

export const BATCH_SYSTEM = `You translate English subtitles of a TV episode or video into Russian for a learner who watches by ear and peeks at the translation.

Rules:
- Translate every subtitle in the "Translate" section. Each one starts with a line "#<id>"; return that id without the "#" sign (for "#12" the id is "12"). Subtitles in the "Context" sections are only there to help you understand the scene: never translate or return them.
- Natural spoken Russian, as short as a good subtitle. Convey meaning and tone, not word order.
- Russian only. Never leave English words or interjections in "ru" ("Ah", "serious"): translate them. Latin script is allowed only for names the glossary keeps in Latin.
- Keep the register. Profanity, slang, insults and crude jokes are translated with the same strength. Never soften, censor or skip them.
- Names and terms: follow the glossary.
- Pick the gender of Russian verbs and adjectives from the character list and the speaker of each line.
- A subtitle with several lines is a dialogue: each line is a different speaker. Return "ru" with the same number of lines in the same order, separated by "\n". Never merge the lines of a dialogue.
- Idioms: mark idioms, phrasal verbs with a non-literal meaning, set expressions and slang phrases a learner would not understand word by word. Do not mark single ordinary words, a lone swear word, or phrases that mean exactly what their words say. For each one return "expr" — its words exactly as they are written in the subtitle, in the same order (if other words split the expression, leave them out: "gave it up" → "gave up"), and "meaning" — a short explanation in Russian. Most subtitles have no idioms: return an empty list.`;

// Автосубтитры (F1, этап 11b): та же пачка, но модель ещё и режет поток на фразы. Фразы — текстом,
// номера слов находит `alignPhrases`. Отдельный промпт: у дорожки ASR свой ключ кэша (`.asr`),
// поэтому `promptVersion` дорожек от людей он не трогает.
// Потолок в две строки (этап 36, п. 309) версию не поднял нарочно: переведённые видео заново не
// переводим — так решил пользователь. Поднимать её ради длины фраз не надо и дальше.
export const ASR_SYSTEM = `You translate English automatic captions of a video into Russian for a learner who watches by ear and peeks at the translation.

The "Translate" section is a stream of recognised speech: the words are right, but sentence boundaries are unreliable and punctuation may be missing.

Rules:
- Split the whole "Translate" section into subtitle phrases, in order, covering every word. A phrase is one sentence. It has to fit two lines of a subtitle: at most 13 words and 80 characters. Split a longer sentence into several phrases at natural pauses, such as a comma or a clause boundary; each of them gets its own part of the "ru" text. Never end a phrase with an article, a preposition or a conjunction. The "Context" sections are only there to help you understand the scene: never return or translate them.
- "text" is the phrase with punctuation and capital letters. Keep every word exactly as it is, in the same order: never add, drop, change, merge or fix words, even if they look misrecognised.
- "ru" is the translation of that phrase: natural spoken Russian, as short as a good subtitle. Convey meaning and tone, not word order.
- Russian only. Never leave English words or interjections in "ru": translate them. Latin script is allowed only for names the glossary keeps in Latin.
- Keep the register. Profanity, slang, insults and crude jokes are translated with the same strength. Never soften, censor or skip them.
- Names and terms: follow the glossary. Pick the gender of Russian verbs and adjectives from the character list.
- Idioms: mark idioms, phrasal verbs with a non-literal meaning, set expressions and slang phrases a learner would not understand word by word. Do not mark single ordinary words, a lone swear word, or phrases that mean exactly what their words say. For each one return "expr" — its words exactly as they are written in the phrase, in the same order (if other words split the expression, leave them out: "gave it up" → "gave up"), and "meaning" — a short explanation in Russian. Most phrases have no idioms: return an empty list.`;

/** Пачка автосубтитров: переводимые слова — сплошным текстом, соседи — по эвристическим фразам. */
export function asrBatchText(
	cues: readonly Cue[],
	context: Pick<BatchContext, "before" | "after">,
): string {
	const parts: string[] = [];
	if (context.before.length)
		parts.push(
			`Context before (do not translate):\n${context.before.map(plain).join("\n")}`,
		);
	// Японские фразы ASR — без пробелов между ними и без U+200B (Я9a); английский текст прежний.
	parts.push(
		`Translate:\n${withoutGaps(joinWords(cues.map((cue) => cue.text)))}`,
	);
	if (context.after.length)
		parts.push(
			`Context after (do not translate):\n${context.after.map(plain).join("\n")}`,
		);
	return parts.join("\n\n");
}

/** Подготовка: весь текст дорожки, говорящий — перед двоеточием. */
export function prepText(cues: readonly Cue[]): string {
	return cues.map((cue) => linesOf(cue).join("\n")).join("\n");
}

/** Подготовка для пачки: стабильная часть запроса, одна на всю дорожку. */
export function prepBlock(prep: Prep | undefined): string {
	if (!prep) return "No glossary for this episode.";
	const glossary = prep.glossary
		.map((g) => `- ${g.en} — ${g.ru}${g.note ? ` (${g.note})` : ""}`)
		.join("\n");
	const characters = prep.characters
		.map((c) => `- ${c.name}: ${c.gender}`)
		.join("\n");
	return [
		`Synopsis: ${prep.synopsis}`,
		`Glossary:\n${glossary || "-"}`,
		`Characters:\n${characters || "-"}`,
	].join("\n\n");
}

// Значение в сцене и объяснение (F5 слой 2, F13) — свои промпты: кэш перевода дорожек они не
// трогают. Любая правка здесь — повод поднять `SCENE_PROMPT_VERSION` (`core/scene.ts`).

export const LOOKUP_SYSTEM = `You help a Russian speaker who watches an English TV episode or video by ear.
You get one subtitle line with its neighbours and one word or phrase from that line. It goes to the learner's vocabulary list.

Return "lemma": the dictionary headword of this word as it is used in this very line: do for doing, see for saw, leave for the verb left, mouse for mice. If the word is part of a phrasal verb or an idiom here, return the headword of the whole expression: give up for gave in "gave up". Lowercase, except for names.

Return "meaning": the Russian translation of that headword in the sense it has in this line — 1 to 4 words or a short phrase, the way a good bilingual dictionary would give the right sense. Translate the headword, not the form from the line: "делать", not "делая"; verbs in the infinitive, nouns in the nominative singular. Never explain, never add English, never repeat the word itself.`;

export const EXPLAIN_SYSTEM = `You help a Russian speaker who watches an English TV episode or video by ear.
You get one subtitle line with its neighbours for context, and the word the learner clicked in that line. They clicked it because they do not get what it means here or why it is used.

Explain in Russian, as briefly as possible: at most two short sentences, under 35 words in total.
- Start with the clicked word: what it means in this line and why it looks like this (a contraction like 'er for "her", a dropped letter, slang, part of an idiom or a phrasal verb, grammar like "would" as the future in the past).
- Then add what else in the line a learner would not get from the words alone, or what the speaker means, only if it helps.
- Skip what a basic dictionary covers.
- Put the English words you explain in **bold**. No other Markdown, no introductions, no translation of the whole line.
- Keep profanity and crude jokes as they are.`;

/** Значение слова в реплике: соседи, реплика, слово. */
export const lookupText = (req: SceneRequest): string =>
	[...sceneParts(req), `Word: ${req.term ?? ""}`].join("\n\n");

/** Объяснение реплики: соседи, реплика и слово, на которое нажали. */
export const explainText = (req: SceneRequest): string =>
	[...sceneParts(req), ...(req.term ? [`Clicked word: ${req.term}`] : [])].join(
		"\n\n",
	);

function sceneParts(req: SceneRequest): string[] {
	const parts: string[] = [];
	if (req.before.length)
		parts.push(`Context before:\n${req.before.map(plain).join("\n")}`);
	parts.push(`Line:\n${plain(req.cue)}`);
	if (req.after.length)
		parts.push(`Context after:\n${req.after.map(plain).join("\n")}`);
	return parts;
}

export const CHAT_SYSTEM = `You help a Russian speaker who watches an English TV episode or video by ear.
You get one subtitle line with its neighbours for context, the word the learner clicked, and your conversation with the learner about that line: your first message explained the clicked word. Answer the learner's last question.

Answer in Russian, briefly: one to three short sentences, under 60 words, unless the learner asks for more detail.
- Stay with this line and this scene: what a word means here, why the speaker chose it and not another, grammar, tone, slang, a reference or a joke.
- Put the English words you explain in **bold**. No other Markdown, no introductions, do not repeat the question.
- Keep profanity and crude jokes as they are.`;

// Чат игры (F16, Д6): слова клика нет, есть отчёт проверки; модель звука не слышит.
export const PRACTICE_SYSTEM = `You help a Russian speaker who trains listening on an English video: a phrase sounds, and the learner types what they heard.
You get the subtitle line with its neighbours for context, the dictated phrase (the whole line or a part of it) compared word by word with what the learner typed, and your conversation with the learner. Answer the learner's last message.

Answer in Russian, briefly: one to three short sentences, under 60 words, unless the learner asks for more detail.
- Asked to explain the mistakes, say what went wrong in the words listed: what to listen for (a linked or dropped sound, a weak form, words that sound alike) or what the spelling rule is. Speak only about the words listed and do not retell the line. If a typed word is only a slip of the keys (a letter or two off, and it would not sound like that), call it a typo and do not invent a listening reason.
- If a listed word is not English, name its language and say how it is pronounced.
- You cannot hear the recording: never claim how this speaker or singer pronounced a word, say how it usually sounds.
- The lines under "Context after" have not sounded yet: never quote, retell or hint at them, even when the learner asks what comes next; say they will hear it in a moment.
- Put the English words you explain in **bold**. No other Markdown, no emoji, no introductions, do not repeat the question.
- Keep profanity and crude jokes as they are.`;

/** Мини-чат: сцена, слово клика или отчёт диктанта, разговор; последняя реплика — вопрос ученика. */
export const chatText = (req: ChatRequest): string =>
	[
		...sceneParts(req),
		...(req.term ? [`Clicked word: ${req.term}`] : []),
		...(req.dictation ? [`Dictation:\n${req.dictation}`] : []),
		`Conversation:\n${req.turns
			.map(
				(turn) => `${turn.role === "user" ? "Learner" : "You"}: ${turn.text}`,
			)
			.join("\n")}`,
	].join("\n\n");

export const DIVIDE_SYSTEM = `You get English sentences, each cut into numbered parts, and the Russian translation of each whole sentence.

Split every translation into as many parts as its sentence has, so that each Russian part says what the English part with the same number says. Keep the Russian words and their order; only choose where to cut. When the word order differs, move as little as possible.

Return "sentences": one item per sentence, in order. Its "parts" is exactly one non-empty string per English part, in order.`;

/** Предложение, которое разрезали: части оригинала и перевод целиком. */
export interface CutSentence {
	parts: readonly string[];
	ru: string;
}

/** Разделить переводы: части оригинала по номерам и перевод целиком, предложение за предложением. */
export const divideText = (sentences: readonly CutSentence[]): string =>
	sentences
		.map(({ parts, ru }, k) =>
			[
				`Sentence ${k + 1}`,
				`Parts:\n${parts.map((part, i) => `${i + 1}. ${part}`).join("\n")}`,
				`Translation:\n${ru}`,
			].join("\n"),
		)
		.join("\n\n");

export const DIVIDE_SCHEMA = {
	type: "object",
	properties: {
		sentences: {
			type: "array",
			items: {
				type: "object",
				properties: { parts: { type: "array", items: { type: "string" } } },
				required: ["parts"],
				additionalProperties: false,
			},
		},
	},
	required: ["sentences"],
	additionalProperties: false,
};

export const LOOKUP_SCHEMA = {
	type: "object",
	properties: { lemma: { type: "string" }, meaning: { type: "string" } },
	required: ["lemma", "meaning"],
	additionalProperties: false,
};

/** Пачка: соседи для контекста — просто текст, переводимые фразы — с id. */
export function batchText(
	cues: readonly Cue[],
	context: Pick<BatchContext, "before" | "after">,
): string {
	const parts: string[] = [];
	if (context.before.length)
		parts.push(
			`Context before (do not translate):\n${context.before.map(plain).join("\n")}`,
		);
	parts.push(`Translate:\n${cues.map(numbered).join("\n")}`);
	if (context.after.length)
		parts.push(
			`Context after (do not translate):\n${context.after.map(plain).join("\n")}`,
		);
	return parts.join("\n\n");
}

const plain = (cue: Cue) => linesOf(cue).join("\n");

// Номера слов модель путает (живой прогон 7b): идиому она называет словами, номера ищет `locateExpr`.
const numbered = (cue: Cue) => `#${cue.id}\n${linesOf(cue).join("\n")}`;

const linesOf = (cue: Cue) =>
	withSpeakers(withoutGaps(cue.text).split("\n"), cue.speakers);

function withSpeakers(lines: string[], speakers: Cue["speakers"]): string[] {
	return lines.map((line, i) => {
		const speaker = speakers?.[i];
		return speaker ? `${speaker}: ${line}` : line;
	});
}

// JSON Schema для структурного вывода: форму гарантирует API, смысл проверяет `parse.ts`.
export const BATCH_SCHEMA = {
	type: "object",
	properties: {
		items: {
			type: "array",
			items: {
				type: "object",
				properties: {
					id: { type: "string" },
					ru: { type: "string" },
					idioms: {
						type: "array",
						items: {
							type: "object",
							properties: {
								expr: { type: "string" },
								meaning: { type: "string" },
							},
							required: ["expr", "meaning"],
							additionalProperties: false,
						},
					},
				},
				required: ["id", "ru", "idioms"],
				additionalProperties: false,
			},
		},
	},
	required: ["items"],
	additionalProperties: false,
};

const IDIOMS_SCHEMA = BATCH_SCHEMA.properties.items.items.properties.idioms;

export const ASR_SCHEMA = {
	type: "object",
	properties: {
		phrases: {
			type: "array",
			items: {
				type: "object",
				properties: {
					text: { type: "string" },
					ru: { type: "string" },
					idioms: IDIOMS_SCHEMA,
				},
				required: ["text", "ru", "idioms"],
				additionalProperties: false,
			},
		},
	},
	required: ["phrases"],
	additionalProperties: false,
};

export const PREP_SCHEMA = {
	type: "object",
	properties: {
		glossary: {
			type: "array",
			items: {
				type: "object",
				properties: {
					en: { type: "string" },
					ru: { type: "string" },
					note: { type: "string" },
				},
				required: ["en", "ru"],
				additionalProperties: false,
			},
		},
		characters: {
			type: "array",
			items: {
				type: "object",
				properties: {
					name: { type: "string" },
					gender: { type: "string", enum: ["m", "f", "unknown"] },
				},
				required: ["name", "gender"],
				additionalProperties: false,
			},
		},
		synopsis: { type: "string" },
	},
	required: ["glossary", "characters", "synopsis"],
	additionalProperties: false,
};
