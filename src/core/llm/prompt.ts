import { type Cue, tokenize } from "../cues";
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
- Translate every subtitle in the "Translate" section, keep its id. Subtitles in the "Context" sections are only there to help you understand the scene: never translate or return them.
- Natural spoken Russian, as short as a good subtitle. Convey meaning and tone, not word order.
- Keep the register. Profanity, slang, insults and crude jokes are translated with the same strength. Never soften, censor or skip them.
- Names and terms: follow the glossary.
- Pick the gender of Russian verbs and adjectives from the character list and the speaker of each line.
- A subtitle may have several lines separated by a line break; each line is a different speaker. Return "ru" with the same number of lines in the same order, separated by "\\n".
- Words of the subtitles to translate are numbered: word[3]. Mark idioms, phrasal verbs with a non-literal meaning, set expressions and slang phrases a learner would not understand word by word. For each one return the numbers of its words in "tokens" (all of them, in order, even if the expression is split by other words), "expr" — the expression as it is written in the subtitle, and "meaning" — a short explanation in Russian. Most subtitles have no idioms: return an empty list.`;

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

/** Пачка: соседи для контекста без номеров, переводимые фразы — с id и номерами слов. */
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

function numbered(cue: Cue): string {
	// Номер — после слова: «You[0] gotta[1]». Нумерация сквозная по всем строкам фразы, как в `tokenize`.
	let text = "";
	let at = 0;
	for (const token of tokenize(cue.text)) {
		text += `${cue.text.slice(at, token.end)}[${token.i}]`;
		at = token.end;
	}
	text += cue.text.slice(at);
	return `#${cue.id}\n${withSpeakers(text.split("\n"), cue.speakers).join("\n")}`;
}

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
								tokens: { type: "array", items: { type: "integer" } },
								expr: { type: "string" },
								meaning: { type: "string" },
							},
							required: ["tokens", "expr", "meaning"],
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
