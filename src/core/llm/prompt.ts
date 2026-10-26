import type { Cue } from "../cues";
import type { BatchContext, Prep } from "../translation";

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

const linesOf = (cue: Cue) => withSpeakers(cue.text.split("\n"), cue.speakers);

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
