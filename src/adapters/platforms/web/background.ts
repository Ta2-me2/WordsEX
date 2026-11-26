import type { PublicPath } from "wxt/browser";
import { browser } from "#imports";
import { decodeSubtitleBytes } from "../../../core/formats/text";
import { POWER_KEY } from "../../settings";
import {
	chooseMainFrame,
	isWebHost,
	siteMatch,
	type VideoInfo,
} from "./detect";
import {
	type EnableAnswer,
	type FetchText,
	type Hello,
	MAX_SUBTITLE_BYTES,
	SITES_KEY,
	WEB,
	WEB_SCRIPT,
	WEB_SCRIPT_ID,
	type WebMessage,
	webPanelKey,
	webTabKey,
} from "./messages";

// Фон «любых сайтов» (этап Л3, DECISIONS п. 204, 215): включение сайта по жесту, регистрация
// скрипта для включённых сайтов, вставка во все кадры вкладки, выбор главного кадра и скачивание
// файлов субтитров. Состояние вкладки — в `storage.session`: сервис-воркер засыпает.

const REINJECT_MIN_MS = 300;
const EXCLUDE = ["*://*.youtube.com/*", "*://*.netflix.com/*"];

interface WebTab {
	/** Главное видео каждого кадра; `null` — видео в кадре нет. */
	frames: Record<string, VideoInfo | null>;
	mainFrameId: number | null;
}

const freshTab = (): WebTab => ({ frames: {}, mainFrameId: null });

const hostOf = (url: string | undefined): string => {
	try {
		return url ? new URL(url).hostname : "";
	} catch {
		return "";
	}
};

async function readSites(): Promise<string[]> {
	const stored = (await browser.storage.local.get(SITES_KEY))[SITES_KEY];
	return Array.isArray(stored)
		? stored.filter((s): s is string => typeof s === "string")
		: [];
}

/** Скрипт зарегистрирован для включённых сайтов и только пока право `<all_urls>` есть. */
export async function syncRegistration(): Promise<void> {
	try {
		const [granted, sites, existing] = await Promise.all([
			browser.permissions.contains({ origins: ["<all_urls>"] }),
			readSites(),
			browser.scripting.getRegisteredContentScripts({ ids: [WEB_SCRIPT_ID] }),
		]);
		if (!granted || !sites.length) {
			if (existing.length)
				await browser.scripting.unregisterContentScripts({
					ids: [WEB_SCRIPT_ID],
				});
			return;
		}
		const script = {
			id: WEB_SCRIPT_ID,
			js: [WEB_SCRIPT.slice(1)],
			matches: sites.map(siteMatch),
			excludeMatches: EXCLUDE,
			runAt: "document_idle" as const,
			allFrames: false,
			persistAcrossSessions: true,
		};
		if (existing.length) await browser.scripting.updateContentScripts([script]);
		else await browser.scripting.registerContentScripts([script]);
	} catch (error) {
		console.warn("[Words EX] регистрация скрипта сайтов не удалась", error);
	}
}

/** В фоне. */
export function serveWeb() {
	const tabs = new Map<number, Promise<WebTab>>();
	const lastInject = new Map<number, number>();
	const pending = new Map<number, ReturnType<typeof setTimeout>>();

	/** Состояние вкладки: из памяти, после сна фона — из `storage.session`. */
	function tabState(tabId: number): Promise<WebTab> {
		let held = tabs.get(tabId);
		if (!held) {
			held = browser.storage.session
				.get(webTabKey(tabId))
				.then(
					(stored) =>
						(stored[webTabKey(tabId)] as WebTab | undefined) ?? freshTab(),
				);
			tabs.set(tabId, held);
		}
		return held;
	}

	const save = (tabId: number, tab: WebTab) =>
		browser.storage.session
			.set({ [webTabKey(tabId)]: tab })
			.catch(() => undefined);

	async function run(tabId: number) {
		lastInject.set(tabId, Date.now());
		try {
			await browser.scripting.executeScript({
				target: { tabId, allFrames: true },
				files: [WEB_SCRIPT as Extract<PublicPath, `${string}.js`>],
			});
		} catch (error) {
			console.warn("[Words EX] вставка скрипта сайта не удалась", error);
		}
	}

	/** Не чаще раза в 300 мс на вкладку; вызов внутри окна откладывается на его конец. */
	function scheduleInject(tabId: number) {
		const wait = REINJECT_MIN_MS - (Date.now() - (lastInject.get(tabId) ?? 0));
		if (wait <= 0) return void run(tabId);
		if (pending.has(tabId)) return;
		pending.set(
			tabId,
			setTimeout(() => {
				pending.delete(tabId);
				void run(tabId);
			}, wait),
		);
	}

	/**
	 * Кадры, которых больше нет, забываем (живая проверка 26.11.2026, kinogo): сайт убрал iframe
	 * одного плеера и показал другой, а прежний о себе не сообщил — его видео оставалось главным,
	 * и новый плеер не получал сессию. Спрашиваем каждый кадр с видео, кроме приславшего отчёт.
	 */
	async function forgetGone(tabId: number, tab: WebTab, sender: number) {
		const others = Object.entries(tab.frames)
			.filter(([id, video]) => video && Number(id) !== sender)
			.map(([id]) => Number(id));
		const alive = await Promise.all(
			others.map((frameId) =>
				browser.tabs
					.sendMessage(tabId, { channel: WEB, op: "ping" }, { frameId })
					.then(
						(answer) => answer === true,
						() => false,
					),
			),
		);
		others.forEach((frameId, i) => {
			if (!alive[i]) delete tab.frames[frameId];
		});
	}

	const isEnabled = async (site: string) =>
		isWebHost(site) && (await readSites()).includes(site);

	async function enable(tabId: number): Promise<EnableAnswer> {
		const tab = await browser.tabs.get(tabId);
		if (!tab.url || !/^https?:/.test(tab.url))
			return { ok: false, error: "not-web" };
		const host = hostOf(tab.url);
		if (!isWebHost(host)) return { ok: false, error: "youtube-netflix" };
		const sites = await readSites();
		if (!sites.includes(host)) sites.push(host);
		// «Навсегда» общее для YouTube, Netflix и всех сайтов (F2): выключено — включаем в последнем
		// режиме, иначе сайт включится, а субтитров не будет.
		const power = (await browser.storage.local.get(POWER_KEY))[POWER_KEY] as
			| { on?: unknown; mode?: unknown }
			| undefined;
		await browser.storage.local.set({
			[SITES_KEY]: sites,
			...(power?.on !== true && {
				[POWER_KEY]: {
					on: true,
					mode: power?.mode === "always" ? "always" : "hear",
					at: Date.now(),
				},
			}),
		});
		await syncRegistration();
		await run(tabId);
		return { ok: true, host };
	}

	async function handle(
		req: WebMessage,
		sender: {
			tab?: { id?: number; url?: string; title?: string };
			frameId?: number;
		},
	): Promise<unknown> {
		switch (req.op) {
			case "enable":
				return enable(req.tabId);
			case "hello": {
				const tab = sender.tab;
				if (!tab || sender.frameId === undefined) return;
				const site = hostOf(tab.url);
				return {
					frameId: sender.frameId,
					site,
					pageUrl: tab.url ?? "",
					title: tab.title ?? "",
					enabled: await isEnabled(site),
				} satisfies Hello;
			}
			case "inject": {
				const tabId = sender.tab?.id;
				if (tabId === undefined) return;
				if (!(await isEnabled(hostOf(sender.tab?.url)))) return;
				scheduleInject(tabId);
				return;
			}
			case "video": {
				const tabId = sender.tab?.id;
				const frameId = sender.frameId;
				if (tabId === undefined || frameId === undefined) return;
				const tab = await tabState(tabId);
				tab.frames[frameId] = req.video;
				await forgetGone(tabId, tab, frameId);
				const main = chooseMainFrame(
					Object.entries(tab.frames).map(([id, video]) => ({
						frameId: Number(id),
						main: video ? 0 : -1,
						videos: video ? [video] : [],
					})),
				);
				const changed = main !== tab.mainFrameId;
				tab.mainFrameId = main;
				await save(tabId, tab);
				if (changed)
					browser.tabs
						.sendMessage(tabId, {
							channel: WEB,
							op: "main-frame",
							frameId: main,
						})
						.catch(() => undefined);
				return { mainFrameId: main };
			}
			case "fetch":
				return download(req.url);
			case "pack": {
				// Переводчик верхней страницы для кадра чужого домена (Л4c, п. 225).
				const tabId = sender.tab?.id;
				const frameId = sender.frameId;
				if (tabId === undefined || frameId === undefined)
					return { ok: false, error: "no-tab" };
				return browser.tabs
					.sendMessage(tabId, { ...req, requester: frameId }, { frameId: 0 })
					.catch((error: unknown) => ({ ok: false, error: String(error) }));
			}
			case "pack-progress": {
				const tabId = sender.tab?.id;
				if (tabId !== undefined)
					browser.tabs
						.sendMessage(
							tabId,
							{
								channel: WEB,
								op: "pack-progress",
								to: req.to,
								loaded: req.loaded,
							},
							{ frameId: req.to },
						)
						.catch(() => undefined);
				return;
			}
			case "panel": {
				// Панель «Серия» → главный кадр вкладки (Л5): там живут источник и плеер.
				const tab = await tabState(req.tabId);
				if (tab.mainFrameId === null) return { ok: false, error: "no-player" };
				return browser.tabs
					.sendMessage(
						req.tabId,
						{ channel: WEB, op: "panel", tabId: req.tabId, body: req.body },
						{ frameId: tab.mainFrameId },
					)
					.catch((error: unknown) => ({ ok: false, error: String(error) }));
			}
			case "panel-state": {
				const tabId = sender.tab?.id;
				if (tabId === undefined) return;
				if (req.state === null)
					await browser.storage.session.remove(webPanelKey(tabId));
				else
					await browser.storage.session.set({
						[webPanelKey(tabId)]: req.state,
					});
				return;
			}
			case "key": {
				// Клавиша из верхней страницы или другого кадра — в главный кадр (Л4b, п. 221).
				const tabId = sender.tab?.id;
				if (tabId === undefined) return;
				const tab = await tabState(tabId);
				if (tab.mainFrameId !== null)
					await browser.tabs
						.sendMessage(
							tabId,
							{ channel: WEB, op: "key", key: req.key },
							{ frameId: tab.mainFrameId },
						)
						.catch(() => undefined);
				return;
			}
			default:
				return;
		}
	}

	browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
		const req = msg as WebMessage | undefined;
		if (req?.channel !== WEB) return;
		// `main-frame` и `ping` идут от фона к кадрам, обратно не приходят.
		if (req.op === "main-frame" || req.op === "ping") return;
		handle(req, sender).then(sendResponse, (error: unknown) =>
			sendResponse({ ok: false, error: String(error) }),
		);
		return true;
	});

	// Новая загрузка верхней страницы — прежние кадры ушли: главного кадра нет, пока не отчитаются.
	browser.tabs.onUpdated.addListener((tabId, change) => {
		if (change.status !== "loading") return;
		const fresh = freshTab();
		tabs.set(tabId, Promise.resolve(fresh));
		void save(tabId, fresh);
		void browser.storage.session.remove(webPanelKey(tabId));
	});
	browser.tabs.onRemoved.addListener((tabId) => {
		tabs.delete(tabId);
		lastInject.delete(tabId);
		clearTimeout(pending.get(tabId));
		pending.delete(tabId);
		void browser.storage.session.remove([webTabKey(tabId), webPanelKey(tabId)]);
	});
	// Право отозвали (или вернули) — регистрация следует за ним.
	browser.permissions.onRemoved.addListener(() => void syncRegistration());
	browser.permissions.onAdded.addListener(() => void syncRegistration());
	void syncRegistration();
}

/** Файл субтитров из фона: без cookie и Referer; текст декодирован. Сбой — значением, не исключением. */
async function download(url: string): Promise<FetchText> {
	try {
		const res = await fetch(url, { credentials: "omit", cache: "no-store" });
		const buffer = await res.arrayBuffer();
		if (buffer.byteLength > MAX_SUBTITLE_BYTES)
			return { ok: false, status: res.status, text: "", error: "too-big" };
		return {
			ok: res.ok,
			status: res.status,
			text: decodeSubtitleBytes(buffer),
		};
	} catch (error) {
		return { ok: false, status: 0, text: "", error: String(error) };
	}
}
