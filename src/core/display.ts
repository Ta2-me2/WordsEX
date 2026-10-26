import { effect, type Signal, signal } from "@preact/signals";
import type { Display } from "./translation";

/** Хранилище настроек: в расширении — `chrome.storage.local` (SPEC §5). */
export interface SettingsStore {
	get(key: string): Promise<unknown>;
	set(key: string, value: unknown): Promise<void>;
}

const KEY = "words-ex:display";
// Решение 6b: по умолчанию размыт. До этапа 27 выбирается в меню кнопки.
export const DEFAULT_DISPLAY: Display = "blur";

const isDisplay = (v: unknown): v is Display =>
	v === "open" || v === "blur" || v === "hidden";

/** Способ показа перевода в «всегда» (F2): сразу по умолчанию, сохранённый — как прочитается. */
export function loadDisplay(store: SettingsStore | null): Signal<Display> {
	const display = signal<Display>(DEFAULT_DISPLAY);
	if (!store) return display;
	let first = true;
	let changed = false;
	effect(() => {
		const value = display.value;
		if (first) {
			first = false;
			return;
		}
		changed = true;
		store.set(KEY, value).catch((error: unknown) => {
			console.warn("[Words EX] настройка не сохранилась", error);
		});
	});
	store
		.get(KEY)
		.catch(() => undefined)
		.then((saved) => {
			// Выбрали в меню раньше, чем прочиталось сохранённое, — выбор главнее.
			if (!changed && isDisplay(saved)) display.value = saved;
		});
	return display;
}
