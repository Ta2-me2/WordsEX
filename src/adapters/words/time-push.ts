import { browser } from "#imports";
import { createNativeTime, sendTransport } from "./native-bridge";
import {
	addTime,
	createTimeSync,
	STUDY_TIME_KEY,
	type TimeStore,
} from "./study-time";
import { STUDY_TIME } from "./time-client";

const store: TimeStore = {
	read: async () =>
		(await browser.storage.local.get(STUDY_TIME_KEY))[STUDY_TIME_KEY],
	write: (value) => browser.storage.local.set({ [STUDY_TIME_KEY]: value }),
	lock: (job) => navigator.locks.request(STUDY_TIME_KEY, job),
};

/**
 * В фоне: время Practice из вкладок — в хранилище, оттуда в Words (М10). Возвращает «Words на
 * связи»: зовётся после удачного `hello`.
 */
export function serveStudyTime(): (
	features: readonly string[] | undefined,
) => void {
	browser.runtime.onMessage.addListener((raw, _sender, sendResponse) => {
		const msg = raw as { channel?: unknown; time?: unknown } | undefined;
		if (msg?.channel !== STUDY_TIME) return;
		addTime(store, msg.time).then(
			() => sendResponse({ ok: true }),
			(error: unknown) => sendResponse({ ok: false, error: String(error) }),
		);
		return true;
	});
	const time = createNativeTime(
		sendTransport((host, message) =>
			browser.runtime.sendNativeMessage(host, message as object),
		),
	);
	const sync = createTimeSync({ store, put: time.put });
	return (features) => void sync.hello(features);
}
