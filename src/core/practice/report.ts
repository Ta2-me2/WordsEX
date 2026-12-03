import type { MarkedWord, Result } from "./marking";

// Отчёт проверки для ИИ (F16, Д6): порт `DictationHelp.explainRequest` из Words.

const quoted = (word: string) => `“${word}”`;

function wordLine({ expected, typed, mark }: MarkedWord): string {
	if (mark === "missing")
		return `- expected ${quoted(expected)}, typed nothing`;
	if (mark === "almost")
		return `- expected ${quoted(expected)}, typed ${quoted(typed)}: only the spelling differs`;
	return `- expected ${quoted(expected)}, typed ${quoted(typed)}`;
}

/** Что написано против того, что звучало: для ИИ, по-английски. Порт `DictationHelp.explainRequest`. */
export function dictationReport(
	text: string,
	result: Result,
	flags: { revealed: boolean; forgiven: boolean },
): string {
	const lines = [`Dictated phrase: ${text.replace(/\s*\n\s*/g, " ")}`];
	if (flags.revealed) {
		lines.push("The learner could not catch it and asked to see the answer.");
		return lines.join("\n");
	}
	const wrong = result.words.filter((word) => word.mark !== "right");
	if (!wrong.length && !result.extra.length) {
		lines.push("The learner typed every word right.");
		return lines.join("\n");
	}
	lines.push("Compared word by word:", ...wrong.map(wordLine));
	if (result.extra.length)
		lines.push(`- words typed after the end: ${result.extra.join(" ")}`);
	if (flags.forgiven)
		lines.push(
			"The learner says the captions are wrong and what they typed is right.",
		);
	return lines.join("\n");
}
