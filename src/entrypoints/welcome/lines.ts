import type { Cue } from "../../core/cues";
import type { Vars } from "../../core/i18n";

// Учебный ролик (этап 37): свои фразы, а не чужой фильм. Перевод фраз и слов — строками каталога:
// он есть на всех 31 языке без ключа и без пакета Chrome. Ключ — пересказ простым английским: его и
// видит тот, у кого перевод на английском, как в самом расширении.

/** Строка на языке перевода (`textIn`). */
export type Say = (key: string, vars?: Vars) => string;

const PHRASE_MS = 5000;

const LINES: [en: string, meaning: (t: Say) => string][] = [
	[
		"We left the city before sunrise.",
		(t) => t("We drove out of town while it was still dark."),
	],
	[
		"The road was completely empty.",
		(t) => t("There was nobody else on the road."),
	],
	[
		"I could see the mountains from far away.",
		(t) => t("The mountains were visible from a great distance."),
	],
	[
		"We pulled over to look at the lake.",
		(t) => t("We stopped by the road to look at the lake."),
	],
	[
		"It was totally worth the drive.",
		(t) => t("The long trip was really a good idea."),
	],
	[
		"Next time I want to stay longer.",
		(t) => t("I’d like to spend more time there next time."),
	],
];

/** Фразы встык: на экране всегда есть текст. */
export const CUES: Cue[] = LINES.map(([text], i) => ({
	id: `welcome-${i}`,
	startMs: i * PHRASE_MS,
	endMs: (i + 1) * PHRASE_MS,
	text,
}));

export const FILM_MS = CUES.length * PHRASE_MS;

/** Куда возвращается ролик с конца: позади всегда две договорённые фразы, ← и ↑ есть что показать. */
export const LOOP_MS = 2 * PHRASE_MS;

export const meaningsIn = (t: Say): ReadonlyMap<string, string> =>
	new Map(CUES.map((cue, i) => [cue.id, LINES[i]?.[1](t) ?? ""]));

/** Фраза, на которой учат словам: слово под «+» и протяжка «pulled over». */
export const WORDS_CUE = 3;
export const SAVE_WORD = 7;
export const DRAG_WORDS = [1, 2] as const;

/** Фраза, на которой спрашивают ИИ: «worth». */
export const AI_CUE = 4;
export const AI_WORD = 3;

/** Слово или выражение в нижнем регистре → значение в этой фразе. Артикль попап объясняет сам. */
const WORDS: Record<string, (t: Say) => string> = {
	we: (t) => t("the speaker and others|we"),
	left: (t) => t("went away from|left"),
	city: (t) => t("a large town|city"),
	before: (t) => t("earlier than|before"),
	sunrise: (t) => t("the time when the sun comes up|sunrise"),
	road: (t) => t("a way for cars|road"),
	was: (t) => t("past form of “be”|was"),
	completely: (t) => t("in every way|completely"),
	empty: (t) => t("with nobody there|empty"),
	i: (t) => t("the person speaking|I"),
	could: (t) => t("was able to|could"),
	see: (t) => t("to notice with your eyes|see"),
	mountains: (t) => t("very high hills|mountains"),
	from: (t) => t("starting at a place|from"),
	far: (t) => t("a long distance|far"),
	away: (t) => t("at a distance|away"),
	pulled: (t) => t("moved something toward you|pulled"),
	over: (t) => t("to the side|over"),
	"pulled over": (t) => t("stopped at the side of the road|pulled over"),
	to: (t) => t("in order to|to"),
	look: (t) => t("to turn your eyes to something|look"),
	at: (t) => t("in the direction of|at"),
	lake: (t) => t("a large area of water with land around it|lake"),
	it: (t) => t("the thing we talk about|it"),
	totally: (t) => t("in every way|totally"),
	worth: (t) => t("good enough for the effort|worth"),
	drive: (t) => t("a trip by car|drive"),
	next: (t) => t("coming after this one|next"),
	time: (t) => t("an occasion|time"),
	want: (t) => t("to wish for|want"),
	stay: (t) => t("to not leave|stay"),
	longer: (t) => t("for more time|longer"),
};

/** Значение слова на языке `t`; незнакомое словосочетание — `null`. */
export const wordIn = (t: Say, word: string): string | null =>
	WORDS[word.toLowerCase()]?.(t) ?? null;

/** Заготовленные ответы ИИ: ключа ещё нет, запросов не уходит. Помечены как пример. */
export const sampleAnswer = (t: Say, word: string): string =>
	word.toLowerCase() === "worth"
		? t(
				"Sample answer. **Worth** means the result was good enough to justify the effort: the drive was long, but they are glad they went.",
			)
		: t(
				"Sample answer. With a key, AI explains what **{word}** means in this very phrase.",
				{ word },
			);

export const sampleReply = (t: Say): string =>
	t(
		"Sample answer. With a key, AI answers your own questions about this phrase.",
	);
