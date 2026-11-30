import { isFaulty, isRight, type Result } from "./marking";

// Итоги диктанта (F16). Записан ответ один раз — на «Next».

/** Как прошла строка. Группы не пересекаются: их сумма — число строк. */
export type Kind = "right" | "help" | "wrong";

export interface Answer {
	index: number;
	key: string;
	/** Слов спрошено и верно. */
	asked: number;
	correct: number;
	/** Строка засчитана: повтор звучит без ввода, во второй круг она не идёт. */
	right: boolean;
	kind: Kind;
	revealed: boolean;
	forgiven: boolean;
	/** Сколько угадывали слова. */
	ms: number;
}

export interface Summary {
	phrases: number;
	asked: number;
	correct: number;
	accuracy: number;
	right: number;
	help: number;
	wrong: number;
	/** Строк подряд без ошибок и подсказок. */
	bestRun: number;
	ms: number;
	/** Строки по порядку клипа. */
	lines: { index: number; kind: Kind }[];
	/** Индексы фраз второго круга. */
	missed: number[];
}

/** Ответ с поправками: Show Me не засчитан, слово-подсказка портит строку, «I was right» прощает ошибки. */
export function answerOf(
	index: number,
	key: string,
	result: Result,
	flags: {
		revealed: boolean;
		wordGiven: boolean;
		forgiven: boolean;
		ms?: number;
	},
): Answer {
	const { revealed, wordGiven, ms = 0 } = flags;
	const forgiven = flags.forgiven && !revealed;
	const asked = result.words.length;
	const correct = forgiven
		? asked
		: result.words.filter((word) => !isFaulty(word)).length;
	const clean = forgiven || isRight(result);
	const kind: Kind = revealed
		? "help"
		: !clean
			? "wrong"
			: wordGiven
				? "help"
				: "right";
	return {
		index,
		key,
		asked,
		correct: revealed ? 0 : correct,
		right: kind === "right",
		kind,
		revealed,
		forgiven,
		ms,
	};
}

/** Незасчитанные строки; на повторённую строку решает последний ответ. */
export function missedOf(answers: readonly Answer[]): number[] {
	const last = new Map(answers.map((answer) => [answer.key, answer]));
	return [...last.values()]
		.filter((answer) => !answer.right)
		.map((answer) => answer.index)
		.sort((a, b) => a - b);
}

export function summarize(answers: readonly Answer[]): Summary {
	let asked = 0;
	let correct = 0;
	let ms = 0;
	let run = 0;
	let bestRun = 0;
	const kinds: Record<Kind, number> = { right: 0, help: 0, wrong: 0 };
	for (const answer of answers) {
		asked += answer.asked;
		correct += answer.correct;
		ms += answer.ms;
		kinds[answer.kind]++;
		run = answer.kind === "right" ? run + 1 : 0;
		bestRun = Math.max(bestRun, run);
	}
	return {
		phrases: answers.length,
		asked,
		correct,
		accuracy: asked ? correct / asked : 0,
		...kinds,
		bestRun,
		ms,
		lines: answers
			.map(({ index, kind }) => ({ index, kind }))
			.sort((a, b) => a.index - b.index),
		missed: missedOf(answers),
	};
}
