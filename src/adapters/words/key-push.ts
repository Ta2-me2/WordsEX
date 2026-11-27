import { browser } from "#imports";
import { BRIDGE_KEY } from "../settings";
import { createKeySync } from "./key-sync";
import { createNativeKeys, sendTransport } from "./native-bridge";

/**
 * В фоне: ключи API из «Settings» — и в Words (27i-c). Возвращает «отправить сейчас»: зовётся после
 * удачной сверки с мостом — тогда известно, умеет ли Words принимать ключи.
 */
export function serveKeySync(): () => void {
	const keys = createNativeKeys(
		sendTransport((host, message) =>
			browser.runtime.sendNativeMessage(host, message as object),
		),
	);
	const sync = createKeySync({
		get: (names) => browser.storage.local.get(names),
		set: (values) => browser.storage.local.set(values),
		link: async () => (await browser.storage.local.get(BRIDGE_KEY))[BRIDGE_KEY],
		put: (items) => keys.put(items),
	});
	browser.storage.local.onChanged.addListener((changes) => {
		void sync.changed(changes);
	});
	void sync.start();
	return () => void sync.flush();
}
