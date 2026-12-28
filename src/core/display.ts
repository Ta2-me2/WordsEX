import { type ReadonlySignal, signal } from "@preact/signals";
import type { Display } from "./translation";

/** Хранилище настроек: в расширении — `chrome.storage.local` (SPEC §5). */
export interface SettingsStore {
	get(key: string): Promise<unknown>;
	set(key: string, value: unknown): Promise<void>;
}

/** Способ показа перевода в «всегда» (F2): выбирается в «Настройках» боковой панели (этап 3c). */
export const DISPLAY_KEY = "words-ex:display";
// Решение 6b: по умолчанию размыт.
export const DEFAULT_DISPLAY: Display = "blur";

export const isDisplay = (v: unknown): v is Display =>
	v === "open" || v === "blur" || v === "hidden";

/**
 * Способ показа на вкладке: сразу по умолчанию, сохранённый — как прочитается. `onChange` —
 * подписка на изменения настройки: панель поменяла — вкладка подхватывает на лету.
 */
export function loadDisplay(
	store: SettingsStore | null,
	onChange?: (cb: () => void) => void,
): ReadonlySignal<Display> {
	const display = signal<Display>(DEFAULT_DISPLAY);
	if (!store) return display;
	const read = () =>
		store
			.get(DISPLAY_KEY)
			.catch(() => undefined)
			.then((saved) => {
				display.value = isDisplay(saved) ? saved : DEFAULT_DISPLAY;
			});
	void read();
	onChange?.(() => void read());
	return display;
}

/** Пауза при наведении на субтитры в «всегда» (С2 п. 2): по умолчанию включена. */
export const HOVER_PAUSE_KEY = "words-ex:hover-pause";

/** Пауза при наведении включена, пока галочку не сняли явно. */
export const isHoverPause = (v: unknown) => v !== false;

/** Настройка паузы при наведении на вкладке: сразу — включена, панель поменяла — на лету. */
export function loadHoverPause(
	store: SettingsStore | null,
	onChange?: (cb: () => void) => void,
): ReadonlySignal<boolean> {
	const enabled = signal(true);
	if (!store) return enabled;
	const read = () =>
		store
			.get(HOVER_PAUSE_KEY)
			.catch(() => undefined)
			.then((saved) => {
				enabled.value = isHoverPause(saved);
			});
	void read();
	onChange?.(() => void read());
	return enabled;
}

/**
 * Пауза после фразы, к которой перешли ←, → или ↓ «на слух» (С1, этап 35): по умолчанию включена.
 * Снята — фраза звучит ещё раз с текстом, и фильм идёт дальше сам.
 */
export const PHRASE_PAUSE_KEY = "words-ex:phrase-pause";

/** Пауза после фразы включена, пока галочку не сняли явно. */
export const isPhrasePause = (v: unknown) => v !== false;

/** Настройка паузы после фразы на вкладке: сразу — включена, панель поменяла — на лету. */
export function loadPhrasePause(
	store: SettingsStore | null,
	onChange?: (cb: () => void) => void,
): ReadonlySignal<boolean> {
	const enabled = signal(true);
	if (!store) return enabled;
	const read = () =>
		store
			.get(PHRASE_PAUSE_KEY)
			.catch(() => undefined)
			.then((saved) => {
				enabled.value = isPhrasePause(saved);
			});
	void read();
	onChange?.(() => void read());
	return enabled;
}

/** Подсветка слов из Words зелёным (F10, 26.11.2026): в Words тысячи слов — почти всё зелёное. */
export const KNOWN_HIGHLIGHT_KEY = "words-ex:known-highlight";

/** Подсветка слов из Words включена, пока галочку не сняли явно. */
export const isKnownHighlight = (v: unknown) => v !== false;

/**
 * Настройка подсветки слов из Words на вкладке: сразу — включена, панель поменяла — на лету.
 * Отмеченные в Words EX слова (коллекция) подсвечиваются всегда.
 */
export function loadKnownHighlight(
	store: SettingsStore | null,
	onChange?: (cb: () => void) => void,
): ReadonlySignal<boolean> {
	const enabled = signal(true);
	if (!store) return enabled;
	const read = () =>
		store
			.get(KNOWN_HIGHLIGHT_KEY)
			.catch(() => undefined)
			.then((saved) => {
				enabled.value = isKnownHighlight(saved);
			});
	void read();
	onChange?.(() => void read());
	return enabled;
}

/** Убирать SDH-пометки на экране (F1, 27k): `[music]`, `(laughs)`, `JOEY:`. По умолчанию — да. */
export const CLEAN_SDH_KEY = "words-ex:clean-sdh";

/** Пометки убираются, пока галочку не сняли явно. */
export const isCleanSdh = (v: unknown) => v !== false;

/**
 * Галочка «Remove SDH marks» на вкладке: сразу — включена, панель поменяла — на лету. Снята —
 * реплика на экране как есть; навигация, перевод и кэш по-прежнему по очищенной.
 */
export function loadCleanSdh(
	store: SettingsStore | null,
	onChange?: (cb: () => void) => void,
): ReadonlySignal<boolean> {
	const enabled = signal(true);
	if (!store) return enabled;
	const read = () =>
		store
			.get(CLEAN_SDH_KEY)
			.catch(() => undefined)
			.then((saved) => {
				enabled.value = isCleanSdh(saved);
			});
	void read();
	onChange?.(() => void read());
	return enabled;
}
