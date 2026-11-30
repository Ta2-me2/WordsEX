import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { browser } from "#imports";
import {
	serveWeb,
	syncRegistration,
} from "../../src/adapters/platforms/web/background";
import {
	AUTO_FIND_KEY,
	EXCLUDED_KEY,
	SCOUT_SCRIPT_ID,
	SITES_KEY,
	WEB,
	WEB_SCRIPT_ID,
	webTabKey,
} from "../../src/adapters/platforms/web/messages";

type Script = { id: string; excludeMatches?: string[]; matches?: string[] };

let granted = true;
let scripts: Map<string, Script>;
let errors: string[];
const executeScript = vi.fn(async (_: unknown) => []);
const sendMessage = vi.fn(async (..._: unknown[]) => undefined);
let url = "https://site.test/1";

const tick = () => new Promise<void>((r) => setTimeout(r, 1));

/** `browser.scripting` с задержками и ошибкой на повторный `id`, как у Chrome. */
function install() {
	scripts = new Map();
	errors = [];
	Object.assign(browser, {
		scripting: {
			async getRegisteredContentScripts({ ids }: { ids: string[] }) {
				await tick();
				return ids.flatMap((id) => scripts.get(id) ?? []);
			},
			async registerContentScripts(list: Script[]) {
				await tick();
				for (const s of list) {
					if (scripts.has(s.id)) {
						errors.push(`Duplicate script ID '${s.id}'`);
						throw new Error(`Duplicate script ID '${s.id}'`);
					}
					scripts.set(s.id, s);
				}
			},
			async updateContentScripts(list: Script[]) {
				await tick();
				for (const s of list) scripts.set(s.id, s);
			},
			async unregisterContentScripts({ ids }: { ids: string[] }) {
				await tick();
				for (const id of ids) scripts.delete(id);
			},
			executeScript,
		},
		permissions: {
			contains: async () => granted,
			onAdded: { addListener() {} },
			onRemoved: { addListener() {} },
		},
	});
	vi.spyOn(browser.tabs, "get").mockImplementation((async () => ({
		id: 7,
		url,
	})) as never);
	vi.spyOn(browser.tabs, "sendMessage").mockImplementation(
		sendMessage as never,
	);
}

/** Сообщение фону от кадра `frameId` вкладки 7. */
function ask(body: object, frameId: number): Promise<unknown> {
	const listener = vi.mocked(browser.runtime.onMessage.addListener).mock
		.calls[0]?.[0] as unknown as (
		msg: unknown,
		sender: unknown,
		reply: (answer: unknown) => void,
	) => unknown;
	return new Promise((resolve) => {
		const kept = listener(
			{ channel: WEB, ...body },
			{ tab: { id: 7, url, title: "T" }, frameId },
			resolve,
		);
		if (!kept) resolve(undefined);
	});
}

const video = {
	width: 960,
	height: 540,
	durationSec: 3000,
	live: false,
	src: "",
	paused: true,
	visible: true,
};
const report = (frameId: number) => ask({ op: "video", video }, frameId);
const local = async (key: string) =>
	(await browser.storage.local.get(key))[key];

beforeEach(async () => {
	vi.restoreAllMocks();
	fakeBrowser.reset();
	granted = true;
	url = "https://site.test/1";
	executeScript.mockReset().mockResolvedValue([]);
	// `ping` отвечает `true`: кадры живы.
	sendMessage
		.mockReset()
		.mockImplementation(
			(async (_: unknown, m: { op: string }) => m.op === "ping") as never,
		);
	install();
	vi.spyOn(browser.runtime.onMessage, "addListener");
	serveWeb();
	await syncRegistration();
});

describe("регистрация (Л8)", () => {
	it("по умолчанию — разведчик на всех сайтах, кроме YouTube, Netflix и заводских исключений", () => {
		expect(scripts.get(SCOUT_SCRIPT_ID)).toMatchObject({
			js: ["content-scripts/scout.js"],
			matches: ["*://*/*"],
			allFrames: true,
			matchOriginAsFallback: true,
			runAt: "document_idle",
			persistAcrossSessions: true,
			excludeMatches: expect.arrayContaining([
				"*://*.youtube.com/*",
				"*://*.netflix.com/*",
				"*://zoom.us/*",
				"*://*.zoom.us/*",
			]),
		});
		expect(scripts.has(WEB_SCRIPT_ID)).toBe(false);
	});

	it("три одновременных syncRegistration не дают ошибки", async () => {
		scripts.clear();
		await browser.storage.local.set({ [SITES_KEY]: ["site.test"] });
		await Promise.all([
			syncRegistration(),
			syncRegistration(),
			syncRegistration(),
		]);
		expect(errors).toEqual([]);
		expect([...scripts.keys()].sort()).toEqual(
			[SCOUT_SCRIPT_ID, WEB_SCRIPT_ID].sort(),
		);
	});

	it("нет права — обе регистрации сняты", async () => {
		await browser.storage.local.set({ [SITES_KEY]: ["site.test"] });
		await syncRegistration();
		expect(scripts.size).toBe(2);
		granted = false;
		await syncRegistration();
		expect(scripts.size).toBe(0);
	});

	it("настройка выключена в хранилище — разведчик снят сам", async () => {
		await browser.storage.local.set({ [AUTO_FIND_KEY]: false });
		await syncRegistration();
		expect(scripts.has(SCOUT_SCRIPT_ID)).toBe(false);
	});

	it("смена исключений в хранилище пересобирает регистрацию", async () => {
		await browser.storage.local.set({
			[EXCLUDED_KEY]: ["other.test", "пло хой"],
		});
		await vi.waitFor(() =>
			expect(scripts.get(SCOUT_SCRIPT_ID)?.excludeMatches).toEqual([
				"*://*.youtube.com/*",
				"*://*.netflix.com/*",
				"*://other.test/*",
				"*://*.other.test/*",
			]),
		);
	});
});

describe("found и hello (Л8)", () => {
	it("found вставляет только web.js в кадр плеера и верхнюю страницу; hello после него — offer", async () => {
		expect(await ask({ op: "hello" }, 5)).toMatchObject({ state: "off" });
		let seen: unknown;
		// Новый кадр спрашивает `hello`, едва его вставили: `found` уже записан.
		executeScript.mockImplementation(async () => {
			seen = await ask({ op: "hello" }, 5);
			return [];
		});
		await ask({ op: "found" }, 5);
		expect(seen).toMatchObject({ state: "offer", site: "site.test" });
		expect(executeScript).toHaveBeenCalledTimes(1);
		expect(executeScript).toHaveBeenCalledWith({
			target: { tabId: 7, frameIds: [0, 5] },
			files: ["/content-scripts/web.js"],
		});
		expect(
			(await browser.storage.session.get(webTabKey(7)))[webTabKey(7)],
		).toMatchObject({ found: { 5: true } });
	});

	it("плеер в верхней странице — один кадр", async () => {
		await ask({ op: "found" }, 0);
		expect(executeScript).toHaveBeenCalledWith(
			expect.objectContaining({ target: { tabId: 7, frameIds: [0] } }),
		);
	});

	it.each([
		["исключённая верхняя страница", "https://us02.zoom.us/j/1"],
		["YouTube", "https://www.youtube.com/watch"],
	])("%s — ничего не вставляет", async (_, top) => {
		url = top;
		await ask({ op: "found" }, 5);
		expect(executeScript).not.toHaveBeenCalled();
		expect(await ask({ op: "hello" }, 5)).toMatchObject({ state: "off" });
	});

	it("настройка выключена — ничего не вставляет", async () => {
		await browser.storage.local.set({ [AUTO_FIND_KEY]: false });
		await ask({ op: "found" }, 5);
		expect(executeScript).not.toHaveBeenCalled();
	});

	it("`inject` из предложения ничего не вставляет", async () => {
		await ask({ op: "found" }, 5);
		executeScript.mockClear();
		await ask({ op: "inject" }, 0);
		expect(executeScript).not.toHaveBeenCalled();
	});
});

describe("adopt, enable, disable (Л8)", () => {
	it("adopt не из главного кадра — отказ", async () => {
		await ask({ op: "found" }, 5);
		await report(5);
		expect(await ask({ op: "adopt" }, 0)).toEqual({
			ok: false,
			error: "refused",
		});
		expect(await local(SITES_KEY)).toBeUndefined();
	});

	it("adopt без находки или на исключённом сайте — отказ", async () => {
		await report(5);
		expect(await ask({ op: "adopt" }, 5)).toMatchObject({ ok: false });
		await ask({ op: "found" }, 5);
		await browser.storage.local.set({ [EXCLUDED_KEY]: ["site.test"] });
		expect(await ask({ op: "adopt" }, 5)).toMatchObject({ ok: false });
		expect(await local(SITES_KEY)).toBeUndefined();
	});

	it("adopt из главного кадра: сайт включён, «навсегда» включено, кадрам — site-on", async () => {
		await ask({ op: "found" }, 5);
		await report(5);
		expect(await ask({ op: "adopt" }, 5)).toEqual({
			ok: true,
			host: "site.test",
		});
		expect(await local(SITES_KEY)).toEqual(["site.test"]);
		expect(await local("words-ex:power")).toMatchObject({ on: true });
		expect(sendMessage).toHaveBeenCalledWith(7, {
			channel: WEB,
			op: "site-on",
		});
		expect(scripts.get(WEB_SCRIPT_ID)?.matches).toEqual(["*://site.test/*"]);
	});

	it("enable убирает хост из исключений, остальные остаются", async () => {
		await browser.storage.local.set({
			[EXCLUDED_KEY]: ["a.test", "site.test"],
		});
		await ask({ op: "enable", tabId: 7 }, 0);
		expect(await local(EXCLUDED_KEY)).toEqual(["a.test"]);
	});

	it("disable: хост — из включённых в исключения, заводские остаются", async () => {
		await browser.storage.local.set({ [SITES_KEY]: ["a.test", "site.test"] });
		await ask({ op: "disable", host: "site.test" }, 0);
		expect(await local(SITES_KEY)).toEqual(["a.test"]);
		expect(await local(EXCLUDED_KEY)).toEqual(
			expect.arrayContaining(["zoom.us", "site.test"]),
		);
		expect(scripts.get(WEB_SCRIPT_ID)?.matches).toEqual(["*://a.test/*"]);
	});
});
