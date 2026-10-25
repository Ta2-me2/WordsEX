import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { withExtension } from "./helpers";

const BUILD_DIR = resolve(".output/chrome-mv3");
const fixture = (name: string) => readFileSync(resolve("tests/fixtures", name));

// Фраза k: [start, end] в мс — как в e2e-cues.json3.
const CUES = [
	[1000, 3000],
	[4000, 6000],
	[7000, 9000],
	[10000, 12000],
	[13000, 15000],
] as const;

// Живой YouTube в автотесте хрупок (согласие, капча, pot), поэтому страница-двойник на домене youtube.com.
async function openFakeYoutube(context: BrowserContext) {
	await context.route("https://www.youtube.com/**", (route) => {
		const url = new URL(route.request().url());
		if (url.pathname === "/api/timedtext") {
			const other = url.searchParams.get("v") === "e2b";
			return route.fulfill({
				contentType: "application/json",
				body: fixture(other ? "e2e-cues-other.json3" : "e2e-cues.json3"),
			});
		}
		if (url.pathname === "/e2e/video.webm") {
			// Без Range-ответов Chromium не умеет перематывать видео.
			const video = fixture("test-video.webm");
			const range = /bytes=(\d+)-(\d*)/.exec(
				route.request().headers().range ?? "",
			);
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
		return route.fulfill({
			contentType: "text/html",
			body: fixture("youtube-page.html"),
		});
	});
	const page = await context.newPage();
	const logs: string[] = [];
	page.on("console", (m) => logs.push(m.text()));
	await page.goto("https://www.youtube.com/watch?v=e2e");
	await expect.poll(() => logs.join("\n")).toContain("5 фраз для e2e");
	await page.locator("video").evaluate((v: HTMLVideoElement) => {
		v.muted = true;
		return v.play();
	});
	await page.locator("body").click();
	return { page, logs };
}

const state = (page: Page) =>
	page.locator("video").evaluate((v: HTMLVideoElement) => ({
		ms: v.currentTime * 1000,
		paused: v.paused,
	}));
const setTime = (page: Page, ms: number) =>
	page.locator("video").evaluate((v: HTMLVideoElement, t) => {
		v.currentTime = t / 1000;
	}, ms);
const cueText = (page: Page) => page.locator("#words-ex-overlay .cue");

async function expectPausedAtEnd(page: Page, index: number) {
	const [start, end] = CUES[index] ?? [0, 0];
	await expect.poll(async () => (await state(page)).paused).toBe(true);
	const { ms } = await state(page);
	expect(ms).toBeGreaterThanOrEqual(start);
	expect(ms).toBeLessThanOrEqual(end + 150);
}

test("← откатывает на начало фразы, показывает её и ставит паузу в конце", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 1);
		const seeks = await page.evaluate(
			() => (window as unknown as { __seeks: number[] }).__seeks,
		);
		expect(Math.abs((seeks.at(-1) ?? 0) - 4000)).toBeLessThanOrEqual(150);
		await expect(cueText(page)).toBeVisible();
	});
});

test("на паузе ← раньше, ↓ повтор, → следующая, Пробел продолжает", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expectPausedAtEnd(page, 1);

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
	});
});

test("в поле ввода стрелки не перехватываются, прочие клавиши идут сайту", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		await setTime(page, 5500);
		await page.locator("#search").click();
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveCount(0);
		expect((await state(page)).ms).toBeGreaterThanOrEqual(5500);

		await page.locator("#search").evaluate((el) => el.blur());
		await page.keyboard.press("j");
		await page.keyboard.press("ArrowLeft");
		const siteKeys = await page.evaluate(
			() => (window as unknown as { __siteKeys: string[] }).__siteKeys,
		);
		expect(siteKeys).toContain("j");
		// Наша ← до сайта не доходит: ни перемотки на 5 с, ни события.
		expect(siteKeys.filter((k) => k === "ArrowLeft")).toHaveLength(1);
	});
});

test("родные субтитры скрыты", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		await expect(page.locator(".ytp-caption-window-container")).toBeHidden();
	});
});

test("переход на другое видео: новая дорожка, всё работает", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context);
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toBeVisible();

		await page.evaluate(() =>
			(window as unknown as { __navigate: (id: string) => void }).__navigate(
				"e2b",
			),
		);
		await expect.poll(() => logs.join("\n")).toContain("1 фраз для e2b");
		await expect(cueText(page)).toHaveCount(0);

		await setTime(page, 3500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Other video.");
	});
});

// Полноэкранный режим (F2): рисуется только fullscreenElement, оверлей и клавиши обязаны туда попасть.
for (const [name, button, insideAlready] of [
	["плеер", "#fs-player", true],
	["обёртка видео вне оверлея", "#fs-box-btn", false],
] as const) {
	test(`полноэкранный режим (${name}): оверлей виден, ← работает, выход возвращает оверлей`, async () => {
		await withExtension(BUILD_DIR, async (context) => {
			const { page } = await openFakeYoutube(context);
			await page.locator(button).click();
			await expect
				.poll(() => page.evaluate(() => !!document.fullscreenElement))
				.toBe(true);
			const host = "#words-ex-overlay";
			// fullscreenchange приходит чуть позже самого перехода.
			await expect
				.poll(() =>
					page.evaluate(
						(sel) =>
							document.fullscreenElement?.contains(document.querySelector(sel)),
						host,
					),
				)
				.toBe(true);
			if (!insideAlready)
				expect(
					await page.evaluate(
						(sel) => document.querySelector(sel)?.parentElement?.id,
						host,
					),
				).toBe("fs-box");

			await setTime(page, 5500);
			await page.keyboard.press("ArrowLeft");
			await expect(cueText(page)).toHaveText("Second line.");
			await expect(cueText(page)).toBeVisible();
			await expectPausedAtEnd(page, 1);

			await page.evaluate(() => document.exitFullscreen());
			await expect
				.poll(() => page.evaluate(() => !!document.fullscreenElement))
				.toBe(false);
			await expect
				.poll(() =>
					page.evaluate(
						(sel) => document.querySelector(sel)?.parentElement?.id,
						host,
					),
				)
				.toBe("movie_player");
		});
	});
}
