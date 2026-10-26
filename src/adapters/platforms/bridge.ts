// Мост MAIN ↔ ISOLATED через window.postMessage (DECISIONS п. 19). Общие сообщения всех платформ.
export const BRIDGE = "words-ex";

// `power` шлёт контент-скрипт: при старте и по кнопке в плеере. Выключенный MAIN сайт не трогает,
// `on: true` — ещё и «пришли дорожку»: контент-скрипт стартует позже MAIN (DECISIONS п. 31).
export type CommonMessage =
	| { source: typeof BRIDGE; type: "power"; on: boolean }
	| { source: typeof BRIDGE; type: "reset" }
	| { source: typeof BRIDGE; type: "no-track"; videoId: string };
