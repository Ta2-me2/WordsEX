import { browser } from "#imports";
import { BRIDGE_KEY } from "../settings";
import { keyStore } from "./key-store";
import { createKeySync } from "./key-sync";
import { createNativeKeys, sendTransport } from "./native-bridge";

/**
 * В фоне: ключи API — общие с Words (27i-c, М9). Возвращает «обменяться сейчас»: зовётся после
 * удачной сверки с мостом — тогда известно, что Words умеет и сменилось ли там что-нибудь.
 */
export function serveKeySync(): () => void {
	const keys = createNativeKeys(
		sendTransport((host, message) =>
			browser.runtime.sendNativeMessage(host, message as object),
		),
	);
	const sync = createKeySync({
		store: keyStore,
		link: async () => (await browser.storage.local.get(BRIDGE_KEY))[BRIDGE_KEY],
		put: (items) => keys.put(items),
		pull: (known) => keys.get(known),
	});
	browser.storage.local.onChanged.addListener((changes) => {
		void sync.changed(changes);
	});
	void sync.start();
	return () => void sync.flush();
}
