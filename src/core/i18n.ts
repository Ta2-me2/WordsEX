import { signal } from "@preact/signals";
import type { SettingsStore } from "./display";
import {
	isLangCode,
	LANG_CODES,
	type LangCode,
	langName,
	MEANINGS_READY,
} from "./languages";

// Язык интерфейса (этап 27, решение пользователя 08.11.2026): по умолчанию английский, в
// «Настройках» — переключатель на русский. Переводы слов и реплик остаются русскими: это не интерфейс.

export type UiLang = "en" | "ru";

export const UI_LANG_KEY = "words-ex:ui-lang";

export const DEFAULT_UI_LANG: UiLang = "en";

export const isUiLang = (v: unknown): v is UiLang => v === "en" || v === "ru";

/** Текущий язык; один на документ. Компоненты Preact, читающие `t`, перерисуются при смене. */
export const uiLang = signal<UiLang>(DEFAULT_UI_LANG);

/** Надпись на текущем языке: английский и русский рядом, без словаря ключей. */
export const t = (en: string, ru: string): string =>
	uiLang.value === "ru" ? ru : en;

/** Склонение по числу: английский — one/many, русский — одна/несколько/много. */
export function plural(
	n: number,
	en: [one: string, many: string],
	ru: [one: string, few: string, many: string],
): string {
	if (uiLang.value !== "ru") return n === 1 ? en[0] : en[1];
	const mod10 = n % 10;
	const mod100 = n % 100;
	if (mod10 === 1 && mod100 !== 11) return ru[0];
	if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return ru[1];
	return ru[2];
}

/** Читает язык из настроек и подхватывает его смену на лету. */
export function loadUiLang(
	store: SettingsStore | null,
	onChange?: (cb: () => void) => void,
): void {
	if (!store) return;
	const read = () =>
		store
			.get(UI_LANG_KEY)
			.catch(() => undefined)
			.then((saved) => {
				uiLang.value = isUiLang(saved) ? saved : DEFAULT_UI_LANG;
			});
	void read();
	onChange?.(() => void read());
}

/** «, ~160 MB» — сколько докачать языковых пакетов (Я3); не знаем или нечего — пусто. */
export function mbText(mb: number | undefined): string {
	if (!mb) return "";
	return t(`, ~${mb} MB`, `, ~${mb} МБ`);
}

// Язык значений (этап 27h, «Meanings in» как в Words): на нём перевод реплик, значения в попапе,
// объяснения и чат ИИ, значения слов в Words. Английский — для тех, кто учит без перевода:
// реплика пересказывается простым английским. С блоком Я — код из 31 языка Words (`MEANINGS_READY`,
// с Я4a-2 — все).

export const MEANINGS_KEY = "words-ex:meanings";

/** Ответов ИИ на этом языке значений ещё нет (Я4a-2, до Я4b): пометка в попапе и в Practice. */
export const answersLaterText = (lang: LangCode): string => {
	const name = langName(lang, uiLang.value);
	return t(
		`AI answers in ${name} will come in a later version`,
		`Ответы ИИ на языке «${name}» — в следующих версиях`,
	);
};

export const DEFAULT_MEANINGS: LangCode = "ru";

export const isMeaningsLang = (v: unknown): v is LangCode =>
	isLangCode(v) && MEANINGS_READY.includes(v);

/** Язык значений из настройки: неизвестное и ещё не готовое — по умолчанию. */
export const meaningsOf = (v: unknown): LangCode =>
	isMeaningsLang(v) ? v : DEFAULT_MEANINGS;

/** Текущий язык значений документа; читает `loadMeanings`. */
export const meaningsLang = signal<LangCode>(DEFAULT_MEANINGS);

export function loadMeanings(
	store: SettingsStore | null,
	onChange?: (cb: () => void) => void,
): void {
	if (!store) return;
	const read = () =>
		store
			.get(MEANINGS_KEY)
			.catch(() => undefined)
			.then((saved) => {
				meaningsLang.value = meaningsOf(saved);
			});
	void read();
	onChange?.(() => void read());
}

// Изучаемые языки (блок Я, Я1): несколько из 31, по умолчанию английский. Видео берёт язык звука,
// если он среди них (Я2a); до того список только хранится.

export const LEARNING_KEY = "words-ex:learning";

export const DEFAULT_LEARNING: readonly LangCode[] = ["en"];

/** Изучаемые из настройки: только коды Words, без повторов, в порядке каталога; пусто — английский. */
export function learningOf(v: unknown): LangCode[] {
	const saved = new Set(Array.isArray(v) ? v.filter(isLangCode) : []);
	const list = LANG_CODES.filter((code) => saved.has(code));
	return list.length ? list : [...DEFAULT_LEARNING];
}

/** Изучаемые языки документа; читает `loadLearning`. */
export const learningLangs = signal<readonly LangCode[]>(DEFAULT_LEARNING);

export function loadLearning(
	store: SettingsStore | null,
	onChange?: (cb: () => void) => void,
): void {
	if (!store) return;
	const read = () =>
		store
			.get(LEARNING_KEY)
			.catch(() => undefined)
			.then((saved) => {
				learningLangs.value = learningOf(saved);
			});
	void read();
	onChange?.(() => void read());
}
