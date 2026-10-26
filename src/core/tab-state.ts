import { effect, type Signal, signal } from "@preact/signals";
import type { Mode } from "./navigation";

/** Вкл/выкл и режим держатся на вкладке (F2): следующая серия, другое видео, перезагрузка. */
export interface TabState {
	enabled: Signal<boolean>;
	mode: Signal<Mode>;
}

const KEY = "words-ex:tab";

type Store = Pick<Storage, "getItem" | "setItem">;

/** `sessionStorage` страницы: он ровно «на вкладке» и общий для SPA-переходов (DECISIONS п. 30). */
export function pageSessionStorage(): Store | null {
	try {
		return window.sessionStorage;
	} catch {
		return null;
	}
}

function read(store: Store | null): { on: boolean; mode: Mode } {
	try {
		const raw = JSON.parse(store?.getItem(KEY) ?? "null") as unknown;
		if (raw && typeof raw === "object") {
			const { on, mode } = raw as Record<string, unknown>;
			return {
				on: on === true,
				mode: mode === "always" ? "always" : "hear",
			};
		}
	} catch {}
	// По умолчанию выключено и «на слух»: видимость по умолчанию — настройка этапа 27.
	return { on: false, mode: "hear" };
}

export function loadTabState(store: Store | null): TabState {
	const saved = read(store);
	const enabled = signal(saved.on);
	const mode = signal<Mode>(saved.mode);
	effect(() => {
		const value = JSON.stringify({ on: enabled.value, mode: mode.value });
		try {
			store?.setItem(KEY, value);
		} catch {}
	});
	return { enabled, mode };
}
