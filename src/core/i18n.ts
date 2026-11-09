import { signal } from "@preact/signals";
import type { SettingsStore } from "./display";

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

// Язык значений (этап 27h, «Meanings in» как в Words): на нём перевод реплик, значения в попапе,
// объяснения и чат ИИ, значения слов в Words. Английский — для тех, кто учит без перевода:
// реплика пересказывается простым английским. Изучаемый язык пока один — английский.

export type MeaningsLang = "en" | "ru";

export const MEANINGS_KEY = "words-ex:meanings";

export const DEFAULT_MEANINGS: MeaningsLang = "ru";

export const isMeaningsLang = (v: unknown): v is MeaningsLang =>
	v === "en" || v === "ru";

/** Язык значений из настройки: неизвестное — по умолчанию. */
export const meaningsOf = (v: unknown): MeaningsLang =>
	isMeaningsLang(v) ? v : DEFAULT_MEANINGS;

/** Текущий язык значений документа; читает `loadMeanings`. */
export const meaningsLang = signal<MeaningsLang>(DEFAULT_MEANINGS);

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
