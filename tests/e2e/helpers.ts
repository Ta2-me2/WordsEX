import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	type BrowserContext,
	chromium,
	expect,
	type Page,
	type Route,
} from "@playwright/test";

export const fixture = (name: string) =>
	readFileSync(resolve("tests/fixtures", name));

// Тестовый ролик с Range-ответами: без них Chromium не умеет перематывать видео.
export function serveVideo(route: Route) {
	const video = fixture("test-video.webm");
	const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range ?? "");
	const start = range ? Number(range[1]) : 0;
	const end = range?.[2] ? Number(range[2]) : video.length - 1;
	return route.fulfill({
		status: range ? 206 : 200,
		contentType: "video/webm",
		headers: {
			"accept-ranges": "bytes",
			"content-range": `bytes ${start}-${end}/${video.length}`,
		},
		body: video.subarray(start, end + 1),
	});
}

// Встроенный Chromium: Chrome stable с версии 137 не загружает расширения флагом.
export async function withExtension(
	dir: string,
	run: (context: BrowserContext, id: string) => Promise<void>,
) {
	const context = await chromium.launchPersistentContext("", {
		channel: "chromium",
		args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
	});
	try {
		const worker =
			context.serviceWorkers()[0] ??
			(await context.waitForEvent("serviceworker"));
		await run(context, new URL(worker.url()).host);
	} finally {
		await context.close();
	}
}

const menuItem = (page: Page, id: string) =>
	page.locator(`#words-ex-menu [data-testid="${id}"]`);

/** Меню кнопки Words EX в плеере (F2): включить или выключить и выбрать режим. */
export async function setPower(
	page: Page,
	on: boolean,
	mode?: "hear" | "always",
) {
	await page.locator("#words-ex-button").click();
	const power = menuItem(page, "power");
	if ((await power.getAttribute("aria-checked")) !== String(on))
		await power.click();
	await expect(power).toHaveAttribute("aria-checked", String(on));
	if (mode) await menuItem(page, `mode-${mode}`).click();
	await page.keyboard.press("Escape");
	await expect(page.locator("#words-ex-menu .menu")).toHaveCount(0);
}

export const isOn = (page: Page) =>
	page.locator("#words-ex-button").getAttribute("aria-pressed");

/** Запись из IndexedDB расширения (этап 5): читаем в service worker, где живёт БД. */
export async function readDb(
	context: BrowserContext,
	table: "videos" | "tracks" | "translations",
	key: string,
): Promise<Record<string, unknown> | null> {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	return worker.evaluate(
		([store, id]) =>
			new Promise<Record<string, unknown> | null>((done, fail) => {
				const open = indexedDB.open("words-ex");
				open.onerror = () => fail(open.error);
				open.onsuccess = () => {
					const db = open.result;
					if (!db.objectStoreNames.contains(store)) {
						db.close();
						return done(null);
					}
					const get = db.transaction(store).objectStore(store).get(id);
					get.onerror = () => fail(get.error);
					get.onsuccess = () => {
						db.close();
						done((get.result as Record<string, unknown>) ?? null);
					};
				};
			}),
		[table, key] as const,
	);
}

/** Подделка переводчика в сборке E2E: availability до загрузки страницы (localStorage сайта). */
export const fakeTranslator = (
	context: BrowserContext,
	availability: "available" | "downloadable" | "unavailable",
) =>
	context.addInitScript((value) => {
		localStorage.setItem("words-ex:fake-translator", value);
	}, availability);

/** Сколько строк перевела подделка на этой странице. */
export const translatedLines = (page: Page) =>
	page.evaluate(() =>
		Number(document.documentElement.dataset.wordsExTranslated ?? 0),
	);

/**
 * Настройки в боковой панели (F12): провайдер и, если задан, ключ. Вопрос перед платным
 * переводом (этап 8) по умолчанию снимаем: тестам Claude он не нужен; `ask` — оставить.
 */
export async function chooseProvider(
	context: BrowserContext,
	id: string,
	provider: "chrome" | "anthropic",
	key?: string,
	{ ask = false } = {},
) {
	const panel = await context.newPage();
	await panel.goto(`chrome-extension://${id}/sidepanel.html`);
	await panel.getByRole("tab", { name: "Настройки" }).click();
	await panel.getByTestId(`provider-${provider}`).check();
	if (key) await panel.getByTestId("anthropic-key").fill(key);
	await panel.getByTestId("paid-confirm").setChecked(ask);
	await panel.getByTestId("save").click();
	await expect(panel.getByTestId("settings-note")).toContainText("Сохранено");
	await panel.close();
}

// Ответ Messages API: текст и причина остановки.
const claudeMessage = (text: string, stop = "end_turn") => ({
	id: "msg_e2e",
	type: "message",
	role: "assistant",
	model: "claude-haiku-5-5",
	content: [{ type: "text", text }],
	stop_reason: stop,
	stop_sequence: null,
	usage: { input_tokens: 100, output_tokens: 50 },
});

const CORS = {
	"access-control-allow-origin": "*",
	"access-control-allow-headers": "*",
	"access-control-allow-methods": "POST, OPTIONS",
};

/** Как ведёт себя поддельный API. Объект читается на каждый запрос: тест может менять его на ходу. */
export interface FakeClaudeOptions {
	/** Сколько первых ответов на пачки испортить. */
	garbage?: number;
	/** Ответить на всё ошибкой HTTP. */
	status?: number;
	/** Сколько первых запросов пачек получат 429 с `retry-after: 0`; `Infinity` — всегда. */
	rateLimit?: number;
	/** После скольких пачек пропадает сеть (запросы пачек обрываются); подготовка проходит. */
	offlineAfter?: number;
	/** Модель отказывается отвечать на пачки (`stop_reason: refusal`). */
	refuse?: boolean;
	/** id фраз каждой пачки, дошедшей до API. */
	onBatch?: (ids: string[]) => void;
}

/**
 * Поддельный API Anthropic: запросы фона перехватываются в контексте. Подготовка — глоссарий,
 * пачка — `claude: <фраза>` с идиомой из первых двух слов. Сбои — по `FakeClaudeOptions`.
 */
export async function fakeClaudeApi(
	context: BrowserContext,
	options: FakeClaudeOptions = {},
) {
	let limited = 0;
	let answered = 0;
	const seen = { prepare: 0, batch: 0 };
	await context.route("https://api.anthropic.com/**", (route) => {
		const request = route.request();
		if (request.method() === "OPTIONS")
			return route.fulfill({ status: 204, headers: CORS });
		const body = request.postDataJSON() as {
			system: string;
			messages: { content: { text: string }[] }[];
		};
		const prepare = body.system.startsWith("You prepare");
		seen[prepare ? "prepare" : "batch"]++;
		// Фразы для перевода — после «Translate:», до контекста после.
		const all = body.messages[0]?.content.map((c) => c.text).join("\n") ?? "";
		const part =
			all.split("Translate:\n")[1]?.split("\n\nContext after")[0] ?? "";
		const blocks = part.split(/^#/m).filter(Boolean);
		if (!prepare) {
			if (limited < (options.rateLimit ?? 0)) {
				limited++;
				return route.fulfill({
					status: 429,
					headers: {
						...CORS,
						"retry-after": "0",
						"access-control-expose-headers": "retry-after",
					},
					contentType: "application/json",
					body: JSON.stringify({
						type: "error",
						error: { type: "rate_limit_error", message: "rate limited" },
					}),
				});
			}
			if (
				options.offlineAfter !== undefined &&
				answered >= options.offlineAfter
			)
				return route.abort("internetdisconnected");
			answered++;
			options.onBatch?.(blocks.map((b) => b.split("\n")[0] ?? ""));
			if (options.refuse)
				return route.fulfill({
					headers: CORS,
					contentType: "application/json",
					body: JSON.stringify(claudeMessage("", "refusal")),
				});
		}
		if (options.status)
			return route.fulfill({
				status: options.status,
				headers: CORS,
				contentType: "application/json",
				body: JSON.stringify({
					type: "error",
					error: { type: "authentication_error", message: "invalid x-api-key" },
				}),
			});
		let text: string;
		if (prepare)
			text = JSON.stringify({
				glossary: [{ en: "Joey", ru: "Джоуи" }],
				characters: [{ name: "Joey", gender: "m" }],
				synopsis: "Тестовое видео.",
			});
		else if (seen.batch <= (options.garbage ?? 0)) text = "не JSON";
		else {
			const items = blocks.map((block) => {
				const [id = "", ...lines] = block.trimEnd().split("\n");
				const line = lines.join("\n");
				return {
					// Как живой Claude: иногда id с «#» из разметки.
					id: Number(id) % 2 ? `#${id}` : id,
					ru: `claude: ${line}`,
					// Идиома — первые два слова реплики: номера слов найдёт расширение.
					idioms: [
						{
							expr: line.split(" ").slice(0, 2).join(" "),
							meaning: "идиома",
						},
					],
				};
			});
			text = JSON.stringify({ items });
		}
		return route.fulfill({
			headers: CORS,
			contentType: "application/json",
			body: JSON.stringify(claudeMessage(text)),
		});
	});
	return seen;
}

/** Строки `usage` серии (этап 8): читаем в service worker, где живёт БД. */
export async function readUsage(
	context: BrowserContext,
	videoKey: string,
): Promise<Record<string, unknown>[]> {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	return worker.evaluate(
		(key) =>
			new Promise<Record<string, unknown>[]>((done, fail) => {
				const open = indexedDB.open("words-ex");
				open.onerror = () => fail(open.error);
				open.onsuccess = () => {
					const db = open.result;
					if (!db.objectStoreNames.contains("usage")) {
						db.close();
						return done([]);
					}
					const all = db.transaction("usage").objectStore("usage").getAll();
					all.onerror = () => fail(all.error);
					all.onsuccess = () => {
						db.close();
						done(
							(all.result as Record<string, unknown>[]).filter(
								(row) => row.videoKey === key,
							),
						);
					};
				};
			}),
		videoKey,
	);
}

/**
 * Панель «Серия» для вкладки с видео `videoKey`. В тесте панель — отдельная вкладка,
 * поэтому id вкладки видео берём из статусов в `storage.session` и передаём через `?tab=`.
 */
export async function openEpisodePanel(
	context: BrowserContext,
	id: string,
	videoKey: string,
): Promise<Page> {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	let tabId = "";
	await expect
		.poll(async () => {
			tabId = await worker.evaluate(async (key) => {
				// В service worker: глобал `chrome` расширения, типов его в тестах нет.
				const { chrome } = globalThis as unknown as {
					chrome: {
						storage: {
							session: { get(k: null): Promise<Record<string, unknown>> };
						};
					};
				};
				const all = await chrome.storage.session.get(null);
				const found = Object.entries(all).find(
					([, status]) =>
						(status as { subtitles?: { videoKey?: string } }).subtitles
							?.videoKey === key,
				);
				return found?.[0].split(":").at(-1) ?? "";
			}, videoKey);
			return tabId;
		})
		.not.toBe("");
	const panel = await context.newPage();
	await panel.goto(`chrome-extension://${id}/sidepanel.html?tab=${tabId}`);
	return panel;
}
