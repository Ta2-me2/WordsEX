import { browser } from "#imports";
import {
	appendRun,
	type Gesture,
	type RecordResult,
	readOptions,
	readRuns,
	SPIKE_CHANNEL,
	SPIKE_COMMAND,
	SPIKE_RUNS_KEY,
	type SpikeRequest,
	type SpikeRun,
	writeOptions,
} from "./spike";

// Спайк звука, фон (этап 21): захват вкладки по любому жесту и журнал запусков.

let creating: Promise<void> | null = null;

export async function ensureOffscreen() {
	const contexts = await browser.runtime.getContexts({
		contextTypes: ["OFFSCREEN_DOCUMENT"],
	});
	if (contexts.length) return;
	creating ??= browser.offscreen
		.createDocument({
			url: "offscreen.html",
			reasons: ["USER_MEDIA"],
			justification: "Запись звука вкладки для карточек Words",
		})
		.finally(() => {
			creating = null;
		});
	await creating;
}

async function hostOf(tabId: number | undefined): Promise<string> {
	if (tabId === undefined) return "";
	try {
		const tab = await browser.tabs.get(tabId);
		return tab.url ? new URL(tab.url).hostname : "";
	} catch {
		return "";
	}
}

// Запуски дописываются по одному: гонка двух записей потеряла бы один.
let writing: Promise<void> = Promise.resolve();
function record(run: SpikeRun) {
	writing = writing.then(async () => {
		const runs = appendRun(await readRuns(), run);
		await browser.storage.session.set({ [SPIKE_RUNS_KEY]: runs });
	});
	return writing;
}

async function capture(
	tabId: number | undefined,
	gesture: Gesture,
	source: "tab" | "tone",
	streamId?: string,
) {
	const opts = await readOptions();
	const at = Date.now();
	const host = await hostOf(tabId);
	const fail = (error: unknown) =>
		record({ at, gesture, source, host, ok: false, error: String(error) });
	let id = streamId;
	if (source === "tab" && !id) {
		try {
			id = await browser.tabCapture.getMediaStreamId({ targetTabId: tabId });
		} catch (error) {
			return fail(error);
		}
	}
	try {
		await ensureOffscreen();
		const result = (await browser.runtime.sendMessage({
			channel: SPIKE_CHANNEL,
			op: "record",
			source,
			streamId: id,
			seconds: opts.seconds,
			wav: opts.wav,
		} satisfies SpikeRequest)) as RecordResult | undefined;
		await record({
			at,
			gesture,
			source,
			host,
			...(result ?? { ok: false, error: "offscreen не ответил" }),
		});
	} catch (error) {
		await fail(error);
	}
}

export function serveAudioSpike() {
	void writeOptions({ icon: false });
	browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
		const req = msg as SpikeRequest | undefined;
		if (req?.channel !== SPIKE_CHANNEL || req.op === "record") return;
		const done = async () => {
			if (req.op === "capture")
				await capture(
					req.tabId ?? sender.tab?.id,
					req.gesture,
					req.source,
					req.streamId,
				);
			else if (req.op === "report") {
				const host = sender.tab?.url
					? new URL(sender.tab.url).hostname
					: await hostOf(req.tabId);
				await record({ ...req.run, host });
			} else {
				await browser.sidePanel.setPanelBehavior({
					openPanelOnActionClick: !req.on,
				});
				await writeOptions({ icon: req.on });
			}
		};
		done().then(
			() => sendResponse({ ok: true }),
			(error: unknown) => sendResponse({ ok: false, error: String(error) }),
		);
		return true;
	});
	browser.action.onClicked.addListener((tab) => {
		void readOptions().then((opts) => {
			if (opts.icon && tab.id !== undefined)
				void capture(tab.id, "icon", "tab");
		});
	});
	browser.commands.onCommand.addListener((command, tab) => {
		if (command === SPIKE_COMMAND && tab?.id !== undefined)
			void capture(tab.id, "hotkey", "tab");
	});
}
