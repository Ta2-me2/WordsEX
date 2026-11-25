import type { PublicPath } from "wxt/browser";
import { browser } from "#imports";
import {
	chooseMainFrame,
	type FetchResult,
	fetchProbe,
	PROBE_SCRIPT,
	type ProbeMessage,
	type ProbeTab,
	probeKey,
	WEB_PROBE,
} from "./probe";

// Фон пробы «любых сайтов» (этап Л1): вставляет скрипт во все кадры вкладки, качает файлы
// (вопрос 3), выбирает главный кадр и передаёт в него клавиши из других кадров (вопрос 4).
// Состояние вкладки лежит в `storage.session`: сервис-воркер засыпает, а панель читает оттуда же.

const REINJECT_MIN_MS = 300;

const freshTab = (): ProbeTab => ({
	injectedAt: Date.now(),
	injectMs: 0,
	injectedFrames: 0,
	lastVia: "click",
	mainFrameId: null,
	frames: {},
	extra: {},
});

const download = (url: string): Promise<FetchResult> =>
	fetchProbe(() => fetch(url, { credentials: "omit", cache: "no-store" }));

/** В фоне. */
export function serveWebProbe() {
	const tabs = new Map<number, Promise<ProbeTab>>();
	const lastInject = new Map<number, number>();

	/** Состояние вкладки: из памяти, после сна фона — из `storage.session`. */
	function tabState(tabId: number): Promise<ProbeTab> {
		let held = tabs.get(tabId);
		if (!held) {
			held = browser.storage.session
				.get(probeKey(tabId))
				.then(
					(stored) =>
						(stored[probeKey(tabId)] as ProbeTab | undefined) ?? freshTab(),
				);
			tabs.set(tabId, held);
		}
		return held;
	}

	const save = (tabId: number, tab: ProbeTab) =>
		browser.storage.session
			.set({ [probeKey(tabId)]: tab })
			.catch(() => undefined);

	async function inject(tabId: number, tab: ProbeTab) {
		const started = performance.now();
		try {
			const results = await browser.scripting.executeScript({
				target: { tabId, allFrames: true },
				files: [PROBE_SCRIPT as Extract<PublicPath, `${string}.js`>],
			});
			tab.injectedFrames = results.length;
			tab.injectError = undefined;
		} catch (error) {
			tab.injectError = String(error);
		}
		tab.injectMs = Math.round(performance.now() - started);
		await save(tabId, tab);
		return {
			ok: !tab.injectError,
			frames: tab.injectedFrames,
			ms: tab.injectMs,
			error: tab.injectError,
		};
	}

	async function handle(
		req: ProbeMessage,
		sender: { tab?: { id?: number }; frameId?: number },
	): Promise<unknown> {
		switch (req.op) {
			case "inject": {
				const tab = freshTab();
				tabs.set(req.tabId, Promise.resolve(tab));
				return inject(req.tabId, tab);
			}
			case "reinject": {
				const tabId = sender.tab?.id;
				if (tabId === undefined) return;
				const now = Date.now();
				if (now - (lastInject.get(tabId) ?? 0) < REINJECT_MIN_MS) return;
				lastInject.set(tabId, now);
				const tab = await tabState(tabId);
				tab.lastVia = "iframe";
				return inject(tabId, tab);
			}
			case "report": {
				const tabId = sender.tab?.id;
				const frameId = sender.frameId;
				if (tabId === undefined || frameId === undefined) return;
				const tab = await tabState(tabId);
				const prev = tab.frames[frameId];
				tab.frames[frameId] = {
					...req.report,
					frameId,
					via: prev ? prev.via : tab.lastVia,
					reportedAt: Date.now(),
				};
				const main = chooseMainFrame(Object.values(tab.frames));
				const changed = main !== tab.mainFrameId;
				tab.mainFrameId = main;
				await save(tabId, tab);
				if (changed)
					browser.tabs
						.sendMessage(tabId, {
							channel: WEB_PROBE,
							op: "main-frame",
							frameId: main,
						})
						.catch(() => undefined);
				return { frameId, mainFrameId: main };
			}
			case "fetch":
				return download(req.url);
			case "fetch-other": {
				const tab = await tabState(req.tabId);
				const result = await download(req.url);
				tab.extra[req.url] = result;
				await save(req.tabId, tab);
				return result;
			}
			case "key": {
				const tabId = sender.tab?.id;
				if (tabId === undefined) return;
				const tab = await tabState(tabId);
				if (tab.mainFrameId !== null)
					await browser.tabs
						.sendMessage(tabId, req, { frameId: tab.mainFrameId })
						.catch(() => undefined);
				return;
			}
			default:
				return;
		}
	}

	browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
		const req = msg as ProbeMessage | undefined;
		if (req?.channel !== WEB_PROBE) return;
		// `main-frame` идёт от фона к кадрам, обратно не приходит.
		if (req.op === "main-frame") return;
		handle(req, sender).then(sendResponse, (error: unknown) =>
			sendResponse({ ok: false, error: String(error) }),
		);
		return true;
	});

	browser.tabs.onRemoved.addListener((tabId) => {
		tabs.delete(tabId);
		lastInject.delete(tabId);
		void browser.storage.session.remove(probeKey(tabId));
	});
}
