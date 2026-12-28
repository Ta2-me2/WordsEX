/** Боковая панель сообщает, что открыта и на какой вкладке (этап 37): по ней идёт последний шаг знакомства. */
export const PANEL_KEY = "words-ex:panel";

export interface PanelState {
	tab: "episode" | "settings";
	at: number;
}
