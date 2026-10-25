// Мост MAIN ↔ ISOLATED через window.postMessage (DECISIONS п. 19). Общие сообщения всех платформ.
export const BRIDGE = "words-ex";

export type CommonMessage =
	| { source: typeof BRIDGE; type: "hello" }
	| { source: typeof BRIDGE; type: "reset" }
	| { source: typeof BRIDGE; type: "no-track"; videoId: string };
