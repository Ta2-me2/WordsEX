import { browser } from "#imports";
import type { BridgeLink } from "../../core/known-sync";

/** Запрос в фон: сверить известные слова с Words (этап М3). */
export const BRIDGE_SYNC = "words-ex:bridge-sync";

/** Из вкладки или панели. Фон спит или мост молчит — глотаем: проверим при следующем поводе. */
export function requestBridgeSync(): Promise<BridgeLink | undefined> {
	return browser.runtime
		.sendMessage({ channel: BRIDGE_SYNC })
		.then((link) => link as BridgeLink | undefined)
		.catch(() => undefined);
}
