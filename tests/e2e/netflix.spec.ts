import { resolve } from "node:path";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { fixture, serveVideo, withExtension } from "./helpers";

const BUILD_DIR = resolve(".output/chrome-mv3");

// Фраза k: [start, end] в мс — как в e2e-netflix-en.ttml.
const CUES = [
	[1000, 3000],
	[4000, 6000],
	[7000, 9000],
	[10000, 12000],
	[13000, 15000],
] as const;

// Netflix в Chromium не играет (нет Widevine): страница-двойник на домене netflix.com
// с API плеера, как его нашла разведка 2a, и CDN субтитров.
async function openFakeNetflix(context: BrowserContext) {
	await context.route("https://*.oca.nflxvideo.net/**", (route) => {
		const id = new URL(route.request().url()).searchParams.get("t") ?? "";
		const file = id.startsWith("1002")
			? "e2e-netflix-other.ttml"
			: id.endsWith("-cc")
				? "e2e-netflix-cc.ttml"
				: "e2e-netflix-en.ttml";
		return route.fulfill({
			contentType: "text/xml",
			headers: { "access-control-allow-origin": "*" },
			body: fixture(file),
		});
	});
	await context.route("https://www.netflix.com/**", (route) => {
		if (new URL(route.request().url()).pathname === "/e2e/video.webm")
			return serveVideo(route);
		return route.fulfill({
			contentType: "text/html",
			body: fixture("netflix-page.html"),
		});
	});
	const page = await context.newPage();
	const logs: string[] = [];
	page.on("console", (m) => logs.push(m.text()));
	await page.goto("https://www.netflix.com/watch/1001");
	await expect.poll(() => logs.join("\n")).toContain("5 фраз для 1001");
	await page.locator("video").evaluate((v: HTMLVideoElement) => v.play());
	await page.locator("body").click();
	return { page, logs };
}

const pageValue = <T>(page: Page, name: string) =>
	page.evaluate(
		(key) => (window as unknown as Record<string, T>)[key] as T,
		name,
	);
const state = (page: Page) =>
	page.locator("video").evaluate((v: HTMLVideoElement) => ({
		ms: v.currentTime * 1000,
		paused: v.paused,
	}));
// Пользователь перематывает интерфейсом Netflix, то есть через API плеера.
// Ждём `seeked`: живой человек не успеет нажать ← в том же такте, что и перемотка.
const userSeek = (page: Page, ms: number) =>
	page.evaluate(
		(t) =>
			new Promise<void>((done) => {
				const video = document.querySelector("video");
				video?.addEventListener("seeked", () => done(), { once: true });
				(window as unknown as { __userSeek(ms: number): void }).__userSeek(t);
			}),
		ms,
	);
const cueText = (page: Page) => page.locator("#words-ex-overlay .cue");

async function expectPausedAtEnd(page: Page, index: number) {
	const [start, end] = CUES[index] ?? [0, 0];
	await expect.poll(async () => (await state(page)).paused).toBe(true);
	const { ms } = await state(page);
	expect(ms).toBeGreaterThanOrEqual(start);
	expect(ms).toBeLessThanOrEqual(end + 150);
}

test("Netflix: субтитры подхватываются сами — английская без CC, родные скрыты", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		// Плеер начал с CC, расширение переключило на английскую без CC.
		expect(await pageValue<string[]>(page, "__setTrackCalls")).toEqual(["en"]);
		await expect(page.locator(".player-timedtext")).toBeHidden();
	});
});

test("Netflix: ← в начало фразы, пауза в конце, навигация — только через API плеера", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		await userSeek(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 1);
		expect(
			Math.abs(
				((await pageValue<number[]>(page, "__apiSeeks")).at(-1) ?? 0) - 4000,
			),
		).toBeLessThanOrEqual(150);

		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("First line.");
		await expectPausedAtEnd(page, 0);

		await page.keyboard.press("ArrowDown");
		await expect(cueText(page)).toHaveText("First line.");
		await expectPausedAtEnd(page, 0);

		await page.keyboard.press("ArrowRight");
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 1);

		await page.keyboard.press("Space");
		await expect(cueText(page)).toHaveCount(0);
		await expect.poll(async () => (await state(page)).paused).toBe(false);

		// Ни одной записи video.currentTime мимо API — на живом Netflix это M7375.
		expect(await pageValue<number>(page, "__directSeeks")).toBe(0);
		// Сайт не получил наши стрелки: иначе Netflix перемотал бы на 10 с.
		const siteKeys = await pageValue<string[]>(page, "__siteKeys");
		expect(siteKeys.filter((k) => k.startsWith("Arrow"))).toEqual([]);
	});
});

test("Netflix: перемотка на незагруженное место (2,5 с) — пауза в конце фразы всё равно ставится", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		await userSeek(page, 5500);
		await page.evaluate(() => {
			(window as unknown as { __seekDelayMs: number }).__seekDelayMs = 2500;
		});
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		// Перемотка дойдёт через 2,5 с, фраза доиграет ещё 2 с. Ждём с запасом: при старой ошибке
		// пауза вставала по старой позиции, а после прихода перемотки видео играло дальше.
		await page.waitForTimeout(6000);
		const { ms, paused } = await state(page);
		expect(paused).toBe(true);
		expect(ms).toBeGreaterThanOrEqual(5800);
		expect(ms).toBeLessThanOrEqual(6150);
		await expect(cueText(page)).toBeVisible();
	});
});

test("Netflix: seeking пришёл не в цель (−400 мс) — пауза в конце фразы всё равно ставится", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		await userSeek(page, 5500);
		await page.evaluate(() => {
			(window as unknown as { __seekLandOffsetMs: number }).__seekLandOffsetMs =
				-400;
		});
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await page.waitForTimeout(3500);
		const { ms, paused } = await state(page);
		expect(paused).toBe(true);
		expect(ms).toBeGreaterThanOrEqual(5800);
		expect(ms).toBeLessThanOrEqual(6150);
		await expect(cueText(page)).toBeVisible();
	});
});

test("Netflix: перемотка пользователем отменяет подсмотр", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		await userSeek(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toBeVisible();
		// Наша перемотка идёт через мост в MAIN: ждём, пока она дойдёт до видео.
		await expect
			.poll(async () => (await pageValue<number[]>(page, "__apiSeeks")).at(-1))
			.toBe(4000);
		// 1,5 с после нашей команды события видео считаются нашими (DECISIONS п. 28).
		await page.waitForTimeout(1600);
		await userSeek(page, 11000);
		await expect(cueText(page)).toHaveCount(0);
	});
});

test("Netflix: полноэкранный режим — оверлей виден, ← работает", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		await page.locator("#fs").click();
		await expect
			.poll(() =>
				page.evaluate(() =>
					document.fullscreenElement?.contains(
						document.querySelector("#words-ex-overlay"),
					),
				),
			)
			.toBe(true);
		await userSeek(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expect(cueText(page)).toBeVisible();
		await expectPausedAtEnd(page, 1);
	});
});

test("Netflix: следующая серия — состояние сброшено, новые субтитры", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeNetflix(context);
		await userSeek(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toBeVisible();

		await page.evaluate(() =>
			(window as unknown as { __nextEpisode(): void }).__nextEpisode(),
		);
		await expect.poll(() => logs.join("\n")).toContain("1 фраз для 1002");
		await expect(cueText(page)).toHaveCount(0);

		await userSeek(page, 4500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Other episode.");
	});
});
