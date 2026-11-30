import { isFaulty, isPerfect, isRight, type Result } from "./marking";

// Итоги диктанта (F16). Записан ответ один раз — на «Next».

export interface Answer {
	index: number;
	key: string;
	/** Слов спрошено и верно. */
	asked: number;
	correct: number;
	/** Строка засчитана: повтор звучит без ввода, в «Practice missed» её нет. */
	right: boolean;
	perfect: boolean;
	revealed: boolean;
	forgiven: boolean;
}

export interface Summary {
	phrases: number;
	accuracy: number;
	perfect: number;
	bestRun: number;
	/** Индексы фраз второго круга. */
	missed: number[];
}

/** Ответ с поправками: Show Me не засчитан, слово-подсказка портит строку, «I was right» прощает ошибки. */
export function answerOf(
	index: number,
	key: string,
	result: Result,
	flags: { revealed: boolean; wordGiven: boolean; forgiven: boolean },
): Answer {
	const { revealed, wordGiven } = flags;
	const forgiven = flags.forgiven && !revealed;
	const asked = result.words.length;
	const correct = forgiven
		? asked
		: result.words.filter((word) => !isFaulty(word)).length;
	return {
		index,
		key,
		asked,
		correct: revealed ? 0 : correct,
		right: !revealed && !wordGiven && (forgiven || isRight(result)),
		perfect: !revealed && (forgiven || isPerfect(result)),
		revealed,
		forgiven,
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
	let perfect = 0;
	let run = 0;
	let bestRun = 0;
	for (const answer of answers) {
		asked += answer.asked;
		correct += answer.correct;
		run = answer.perfect ? run + 1 : 0;
		if (answer.perfect) perfect++;
		bestRun = Math.max(bestRun, run);
	}
	return {
		phrases: answers.length,
		accuracy: asked ? correct / asked : 0,
		perfect,
		bestRun,
		missed: missedOf(answers),
	};
}
