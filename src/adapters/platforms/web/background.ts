import type { PublicPath } from "wxt/browser";
import { browser } from "#imports";
import { decodeSubtitleBytes } from "../../../core/formats/text";
import { POWER_KEY } from "../../settings";
import {
	chooseMainFrame,
	isWebHost,
	type SiteState,
	siteMatch,
	siteState,
	type VideoInfo,
} from "./detect";
import {
	AUTO_FIND_KEY,
	type EnableAnswer,
	EXCLUDED_KEY,
	type FetchText,
	type Hello,
	MAX_SUBTITLE_BYTES,
	SCOUT_SCRIPT,
	SCOUT_SCRIPT_ID,
	SITES_KEY,
	WEB,
	WEB_HOOK_SCRIPT,
	WEB_SCRIPT,
	WEB_SCRIPT_ID,
	type WebMessage,
	webPanelKey,
	webTabKey,
} from "./messages";
import { EXCLUDED_DEFAULT, hostList, hostOf, isPlainHost } from "./sites";

// Фон «любых сайтов» (этап Л3, DECISIONS п. 204, 215): включение сайта по жесту, регистрация
// скрипта для включённых сайтов, вставка во все кадры вкладки, выбор главного кадра и скачивание
// файлов субтитров. Состояние вкладки — в `storage.session`: сервис-воркер засыпает.

const REINJECT_MIN_MS = 300;
const EXCLUDE = ["*://*.youtube.com/*", "*://*.netflix.com/*"];

interface WebTab {
	/** Главное видео каждого кадра; `null` — видео в кадре нет. */
	frames: Record<string, VideoInfo | null>;
	mainFrameId: number | null;
	/** Кадры, где разведчик нашёл плеер (Л8). */
	found?: Record<string, true>;
}

const freshTab = (): WebTab => ({ frames: {}, mainFrameId: null });

async function readSites(): Promise<string[]> {
	return hostList((await browser.storage.local.get(SITES_KEY))[SITES_KEY], []);
}

async function readExcluded(): Promise<string[]> {
	return hostList(
		(await browser.storage.local.get(EXCLUDED_KEY))[EXCLUDED_KEY],
		EXCLUDED_DEFAULT,
	);
}

const hasRight = () =>
	browser.permissions.contains({ origins: ["<all_urls>"] });

/** Разведчик работает: право есть и настройка «Find players on all sites» не выключена. */
async function readAuto(): Promise<boolean> {
	const [granted, stored] = await Promise.all([
		hasRight(),
		browser.storage.local.get(AUTO_FIND_KEY),
	]);
	return granted && stored[AUTO_FIND_KEY] !== false;
}

/** Шаблоны исключений: хост и поддомены. Негодный хост сломал бы всю регистрацию — пропускаем. */
const excludePatterns = (hosts: string[]) =>
	hosts
		.map((host) => host.trim().toLowerCase().replace(/\.$/, ""))
		.filter(isPlainHost)
		.flatMap((host) =>
			/^[\d.]+$/.test(host)
				? [siteMatch(host)]
				: [siteMatch(host), siteMatch(`*.${host}`)],
		);

type Registered = Parameters<
	typeof browser.scripting.registerContentScripts
>[0][number];

type ScriptToRegister = Omit<Registered, "id" | "css"> & { js: string[] };

/** Скрипт с этим `id` зарегистрирован (`script`) или снят (`null`). */
async function register(id: string, script: ScriptToRegister | null) {
	const existing = await browser.scripting.getRegisteredContentScripts({
		ids: [id],
	});
	if (!script) {
		if (existing.length)
			await browser.scripting.unregisterContentScripts({ ids: [id] });
		return;
	}
	if (existing.length)
		await browser.scripting.updateContentScripts([{ ...script, id }]);
	else await browser.scripting.registerContentScripts([{ ...script, id }]);
}

async function applyRegistration(): Promise<void> {
	try {
		const [granted, sites] = await Promise.all([hasRight(), readSites()]);
		await register(
			WEB_SCRIPT_ID,
			granted && sites.length
				? {
						js: [WEB_SCRIPT.slice(1)],
						matches: sites.map(siteMatch),
						excludeMatches: EXCLUDE,
						runAt: "document_idle",
						allFrames: false,
						persistAcrossSessions: true,
					}
				: null,
		);
	} catch (error) {
		console.warn("[Words EX] регистрация скрипта сайтов не удалась", error);
	}
	try {
		const [auto, excluded] = await Promise.all([readAuto(), readExcluded()]);
		await register(
			SCOUT_SCRIPT_ID,
			auto
				? {
						js: [SCOUT_SCRIPT.slice(1)],
						matches: ["*://*/*"],
						excludeMatches: [...EXCLUDE, ...excludePatterns(excluded)],
						runAt: "document_idle",
						allFrames: true,
						matchOriginAsFallback: true,
						persistAcrossSessions: true,
					}
				: null,
		);
	} catch (error) {
		console.warn("[Words EX] регистрация разведчика не удалась", error);
	}
}

let syncing: Promise<void> = Promise.resolve();

/**
 * Скрипт сайтов и разведчик (Л8) зарегистрированы, пока право `<all_urls>` есть. Вызовы — по очереди:
 * две одновременные регистрации с одним `id` дают ошибку.
 */
export function syncRegistration(): Promise<void> {
	syncing = syncing.then(applyRegistration);
	return syncing;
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
			// Сначала MAIN-мир: перехват ответов плеера должен стоять раньше, чем плеер их попросит.
			await browser.scripting
				.executeScript({
					target: { tabId, allFrames: true },
					world: "MAIN",
					files: [WEB_HOOK_SCRIPT as Extract<PublicPath, `${string}.js`>],
				})
				.catch((error: unknown) =>
					console.warn("[Words EX] перехват субтитров не встал", error),
				);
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
			if (alive[i]) return;
			delete tab.frames[frameId];
			delete tab.found?.[frameId];
		});
	}

	const isEnabled = async (site: string) =>
		isWebHost(site) && (await readSites()).includes(site);

	async function stateOf(host: string, found: boolean): Promise<SiteState> {
		const [sites, excluded, auto] = await Promise.all([
			readSites(),
			readExcluded(),
			readAuto(),
		]);
		return siteState({ host, sites, excluded, auto, found });
	}

	const hasFound = async (tabId: number) =>
		Object.keys((await tabState(tabId)).found ?? {}).length > 0;

	/** Кнопка-предложение (Л8): только `web.js`, без перехвата, в кадр плеера и в верхнюю страницу. */
	async function injectOffer(tabId: number, frameId: number) {
		await browser.scripting
			.executeScript({
				target: { tabId, frameIds: [...new Set([0, frameId])] },
				files: [WEB_SCRIPT as Extract<PublicPath, `${string}.js`>],
			})
			.catch((error: unknown) =>
				console.warn("[Words EX] предложение не встало", error),
			);
	}

	async function enable(tabId: number): Promise<EnableAnswer> {
		const tab = await browser.tabs.get(tabId);
		if (!tab.url || !/^https?:/.test(tab.url))
			return { ok: false, error: "not-web" };
		const host = hostOf(tab.url);
		if (!isWebHost(host)) return { ok: false, error: "youtube-netflix" };
		const [sites, excluded] = await Promise.all([readSites(), readExcluded()]);
		if (!sites.includes(host)) sites.push(host);
		// «Навсегда» общее для YouTube, Netflix и всех сайтов (F2): выключено — включаем в последнем
		// режиме, иначе сайт включится, а субтитров не будет.
		const power = (await browser.storage.local.get(POWER_KEY))[POWER_KEY] as
			| { on?: unknown; mode?: unknown }
			| undefined;
		await browser.storage.local.set({
			[SITES_KEY]: sites,
			// Ручное включение важнее исключений (Л8).
			...(excluded.includes(host) && {
				[EXCLUDED_KEY]: excluded.filter((h) => h !== host),
			}),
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
		// Кадры с предложением (Л8) уже стоят: повторная вставка их не перезапустит.
		browser.tabs
			.sendMessage(tabId, { channel: WEB, op: "site-on" })
			.catch(() => undefined);
		return { ok: true, host };
	}

	/** Выключить сайт (Л8): из включённых — в исключения. */
	async function disable(host: string): Promise<void> {
		const [sites, excluded] = await Promise.all([readSites(), readExcluded()]);
		if (!excluded.includes(host)) excluded.push(host);
		await browser.storage.local.set({
			[SITES_KEY]: sites.filter((h) => h !== host),
			[EXCLUDED_KEY]: excluded,
		});
		await syncRegistration();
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
			case "disable":
				await disable(req.host);
				return { ok: true };
			case "found": {
				const tabId = sender.tab?.id;
				const frameId = sender.frameId;
				if (tabId === undefined || frameId === undefined) return;
				const state = await stateOf(hostOf(sender.tab?.url), true);
				if (state === "off") return;
				if (state === "on") {
					scheduleInject(tabId);
					return;
				}
				// Сначала запомнить, потом вставить: `hello` нового кадра читает `found`.
				const tab = await tabState(tabId);
				tab.found = { ...tab.found, [frameId]: true };
				await save(tabId, tab);
				await injectOffer(tabId, frameId);
				return;
			}
			case "adopt": {
				const tabId = sender.tab?.id;
				const refuse: EnableAnswer = { ok: false, error: "refused" };
				if (tabId === undefined || sender.frameId === undefined) return refuse;
				const tab = await tabState(tabId);
				if (tab.mainFrameId !== sender.frameId) return refuse;
				// `on` — сайт уже включили в другой вкладке: здесь осталось запустить сессию.
				const state = await stateOf(
					hostOf(sender.tab?.url),
					await hasFound(tabId),
				);
				return state === "off" ? refuse : enable(tabId);
			}
			case "hello": {
				const tab = sender.tab;
				if (!tab || sender.frameId === undefined) return;
				const site = hostOf(tab.url);
				return {
					frameId: sender.frameId,
					site,
					pageUrl: tab.url ?? "",
					title: tab.title ?? "",
					state: await stateOf(
						site,
						tab.id !== undefined && (await hasFound(tab.id)),
					),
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
		// `main-frame`, `ping` и `site-on` идут от фона к кадрам, обратно не приходят.
		if (req.op === "main-frame" || req.op === "ping" || req.op === "site-on")
			return;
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
	// Включённые сайты, исключения или настройку сменила панель (Л8).
	browser.storage.onChanged.addListener((changes, area) => {
		if (area !== "local") return;
		if ([SITES_KEY, EXCLUDED_KEY, AUTO_FIND_KEY].some((key) => key in changes))
			void syncRegistration();
	});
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
