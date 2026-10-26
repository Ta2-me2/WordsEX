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
