import { type ReadonlySignal, signal } from "@preact/signals";
import type { SettingsStore } from "../display";
import type { Level } from "./blanks";
import type { Hint } from "./marking";
import type { Repeats } from "./phrases";

/** Общие настройки Practice (F16); что помнится для видео — Д4. */
export const PRACTICE_KEY = "words-ex:practice";

export interface PracticeSettings {
	level: Level;
	hint: Hint;
	repeats: Repeats;
	/** Высота полосы размытия — доля кадра. */
	blurHeight: number;
}

export const DEFAULT_PRACTICE: PracticeSettings = {
	level: "all",
	hint: "firstLetter",
	repeats: "play",
	blurHeight: 0.35,
};

export const clampBlur = (v: number): number => Math.min(1, Math.max(0.1, v));

const LEVELS: readonly Level[] = ["all", "half", "few"];
const HINTS: readonly Hint[] = ["firstLetter", "length", "none"];
const REPEATS: readonly Repeats[] = ["play", "type"];

/** Каждое поле отдельно: негодное — по умолчанию. */
export function parsePractice(v: unknown): PracticeSettings {
	const raw = (typeof v === "object" && v !== null ? v : {}) as Record<
		string,
		unknown
	>;
	const { blurHeight } = raw;
	return {
		level: LEVELS.find((x) => x === raw.level) ?? DEFAULT_PRACTICE.level,
		hint: HINTS.find((x) => x === raw.hint) ?? DEFAULT_PRACTICE.hint,
		repeats: REPEATS.find((x) => x === raw.repeats) ?? DEFAULT_PRACTICE.repeats,
		blurHeight:
			typeof blurHeight === "number" && Number.isFinite(blurHeight)
				? clampBlur(blurHeight)
				: DEFAULT_PRACTICE.blurHeight,
	};
}

export interface PracticeSettingsControl {
	value: ReadonlySignal<PracticeSettings>;
	set(patch: Partial<PracticeSettings>): void;
}

export function createPracticeSettings(
	store: SettingsStore | null,
	onChange?: (cb: () => void) => void,
): PracticeSettingsControl {
	const value = signal(DEFAULT_PRACTICE);
	// Чтение, начатое до правки, её не затирает.
	let edits = 0;
	const read = async () => {
		const mine = edits;
		const saved = await store?.get(PRACTICE_KEY).catch(() => undefined);
		if (mine === edits) value.value = parsePractice(saved);
	};
	if (store) {
		void read();
		onChange?.(() => void read());
	}
	return {
		value,
		set(patch) {
			edits++;
			value.value = parsePractice({ ...value.peek(), ...patch });
			store
				?.set(PRACTICE_KEY, value.peek())
				.catch((error: unknown) =>
					console.warn("[Words EX] настройки Practice не записались", error),
				);
		},
	};
}

// «Текст песни» на языках Words с пробелами (Я8a): так подписывают ролики с текстом в кадре.
// Общие слова вроде `text` не берём: размытие включилось бы на любом ролике о тексте.
const LYRIC_WORDS = [
	"lyrics?",
	"karaok[eé]",
	"караоке",
	"songtext",
	"letra",
	"paroles",
	"testo",
	"songtekst",
	"sangtekst",
	"låttext",
	"tekst piosenki",
	"текст песни",
	"текст пісні",
	"şarkı sözleri",
	"sözleri",
	"dalszöveg",
	"versuri",
	"text písně",
	"sanoitukset",
	"lirik",
	"lời bài hát",
	"στίχοι",
	"كلمات",
	"מילים",
	"गीत के बोल",
	"ტექსტი",
	"가사",
];
// Слово целиком: `\b` не знает букв не из латиницы.
const LYRIC = new RegExp(
	`(?<![\\p{L}\\p{N}])(?:${LYRIC_WORDS.join("|")})(?![\\p{L}\\p{N}])`,
	"iu",
);

/** Текст песни обычно прямо в кадре. */
export const isLyricTitle = (title: string): boolean => LYRIC.test(title);
