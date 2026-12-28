import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { unzipSync } from "fflate";
import { parseAsrJson3 } from "../../src/adapters/platforms/youtube/json3";
import { segmentWords } from "../../src/core/asr";
import { UI_LANGS } from "../../src/core/i18n";
import { deckFullName } from "../../src/core/outbox";
import type { PracticeRow } from "../../src/core/practice/memory";
import {
	DEFAULT_STYLE,
	FONTS,
	type FontId,
	PLATES,
	type PlateId,
	SUBTITLE_STYLE_KEY,
} from "../../src/core/subtitle-style";
import { syntheticSnapshot } from "../../tools/fake-bridge/snapshot";
import {
	AUTOPLAY,
	bridgeSnapshot,
	bridgeSnapshotDe,
	chooseDisplay,
	chooseProvider,
	englishLeaks,
	type FakeCloudOptions,
	fakeClaudeApi,
	fakeCustomApi,
	fakeGeminiApi,
	fakeTranslator,
	fixture,
	importKnownPack,
	inboxFiles,
	isOn,
	layoutProblems,
	openEpisodePanel,
	packEntries,
	peekCounts,
	powerMode,
	pseudoLeaks,
	readAll,
	readAudio,
	readDb,
	readDownloads,
	readKnown,
	readPeeks,
	readUsage,
	readWords,
	serveVideo,
	setPower,
	spyDownloads,
	storePower,
	storeSettings,
	TAB_SHARE,
	translatedLines,
	translatorStatus,
	untranslatedEnglish,
	useTone,
	waitStored,
	withBridge,
	withExtension,
	wordsPack,
} from "./helpers";

const BUILD_DIR = resolve(".output/chrome-mv3");

// Фраза k: [start, end] в мс — как в e2e-cues.json3.
const CUES = [
	[1000, 3000],
	[4000, 6000],
	[7000, 9000],
	[10000, 12000],
	[13000, 15000],
] as const;

// Живой YouTube в автотесте хрупок (согласие, капча, pot), поэтому страница-двойник на домене youtube.com.
async function openFakeYoutube(
	context: BrowserContext,
	enabled = true,
	video: { id: string; ready: string; query?: string } = {
		id: "e2e",
		ready: "5 фраз для e2e",
	},
) {
	const transcriptCalls: unknown[] = [];
	await context.route("https://www.youtube.com/**", (route) => {
		const url = new URL(route.request().url());
		if (url.pathname === "/youtubei/v1/get_transcript") {
			transcriptCalls.push(route.request().postDataJSON());
			const sent = transcriptCalls.at(-1) as { params?: string };
			return sent.params === "e2e-params-e2pot"
				? route.fulfill({
						contentType: "application/json",
						body: fixture("e2e-transcript.json"),
					})
				: route.fulfill({ status: 500, body: "" });
		}
		if (url.pathname === "/api/timedtext") {
			const v = url.searchParams.get("v");
			// Сбой pot (этап 26): пустое тело вместо субтитров. `e2late` (Я10a, Н4) — пусто без pot.
			if (
				v === "e2pot" ||
				v === "e2dead" ||
				(v === "e2late" && !url.searchParams.get("pot"))
			)
				return route.fulfill({ contentType: "application/json", body: "" });
			// Блок Я (Я2a): немецкие реплики по `lang=de`, испанские и французские (Я4a) — по своему.
			// Я9a: японские и китайские — свои; японский ASR — куски без пробелов.
			if (v?.startsWith("e2ya-")) {
				const lang = url.searchParams.get("lang");
				return route.fulfill({
					contentType: "application/json",
					body: fixture(
						lang === "ja" && url.searchParams.get("kind") === "asr"
							? "e2e-asr-ja.json3"
							: lang === "zh-Hans"
								? "e2e-cues-zh.json3"
								: lang === "de" ||
										lang === "es" ||
										lang === "fr" ||
										lang === "ja"
									? `e2e-cues-${lang}.json3`
									: "e2e-cues.json3",
					),
				});
			}
			if (v === "e2song")
				return route.fulfill({
					contentType: "application/json",
					body: songCaptions(),
				});
			if (v === "e2long")
				return route.fulfill({
					contentType: "application/json",
					body: longCaptions(),
				});
			if (v === "e2lines" || v === "e2two")
				return route.fulfill({
					contentType: "application/json",
					body: v === "e2lines" ? realAsr() : twoLines(),
				});
			return route.fulfill({
				contentType: "application/json",
				body: fixture(
					v === "e2p"
						? "e2e-practice.json3"
						: v === "e2asr"
							? "e2e-asr.json3"
							: v === "e2b"
								? "e2e-cues-other.json3"
								: v === "e2w"
									? "e2e-cues-words.json3"
									: v === "e2i"
										? "e2e-cues-idioms.json3"
										: v === "e2s"
											? "e2e-cues-saved.json3"
											: "e2e-cues.json3",
				),
			});
		}
		if (url.pathname === "/e2e/video.webm") return serveVideo(route);
		return route.fulfill({
			contentType: "text/html",
			body: fixture("youtube-page.html"),
		});
	});
	const page = await context.newPage();
	const logs: string[] = [];
	page.on("console", (m) => logs.push(m.text()));
	await page.goto(
		`https://www.youtube.com/watch?v=${video.id}${video.query ?? ""}`,
	);
	// Новая вкладка начинает выключенной: включаем кнопкой в плеере.
	if (enabled) {
		await setPower(page, true);
		await expect.poll(() => logs.join("\n")).toContain(video.ready);
	}
	await page.locator("video").evaluate((v: HTMLVideoElement) => {
		v.muted = true;
		return v.play();
	});
	// Фокус странице — кликом в пустой угол: клик по плееру ставит паузу.
	await page.mouse.click(5, 715);
	return { page, logs, transcriptCalls };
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
// Только реплика: перевод живёт в той же плашке ниже (`.ru`).
const cueText = (page: Page) => page.locator("#words-ex-overlay .lines");
const ruText = (page: Page) => page.getByTestId("translation");

async function expectPausedAtEnd(page: Page, index: number) {
	const [start, end] = CUES[index] ?? [0, 0];
	// Запас по времени: в полном прогоне машина занята, пятый подсмотр подряд опаздывал.
	await expect
		.poll(async () => (await state(page)).paused, { timeout: 15_000 })
		.toBe(true);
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
		// Субтитры от людей — без подсветки слов (этап 11c): времени слов у них нет.
		await expect(page.locator("#words-ex-overlay .w").first()).toBeVisible();
		await expect(page.locator("#words-ex-overlay .w[data-ahead]")).toHaveCount(
			0,
		);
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

// Этап 3: кнопка в плеере и режим «всегда».
const nativeCaptions = (page: Page) =>
	page.locator(".ytp-caption-window-container");
const siteKeys = (page: Page) =>
	page.evaluate(
		() => (window as unknown as { __siteKeys: string[] }).__siteKeys,
	);
const lastSeek = (page: Page) =>
	page.evaluate(
		() => (window as unknown as { __seeks: number[] }).__seeks.at(-1) ?? 0,
	);

test("выключено: ← перематывает на 5 с силами сайта, родные субтитры на месте", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context, false);
		expect(await isOn(page)).toBe("false");
		await expect(nativeCaptions(page)).toBeVisible();
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
		await setTime(page, 8000);
		await page.keyboard.press("ArrowLeft");
		await expect.poll(async () => (await state(page)).ms).toBeLessThan(3100);
		expect((await state(page)).ms).toBeGreaterThanOrEqual(2900);
		await expect(cueText(page)).toHaveCount(0);
		expect(await siteKeys(page)).toContain("ArrowLeft");
		// Выключенный MAIN субтитры не качает.
		expect(logs.join("\n")).not.toContain("фраз для");
	});
});

test("кнопка: включено — работает С1, выключено — снова сайт", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context, false);
		await setPower(page, true);
		await expect.poll(() => logs.join("\n")).toContain("5 фраз для e2e");
		expect(await isOn(page)).toBe("true");
		await expect(nativeCaptions(page)).toBeHidden();
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 1);

		await setPower(page, false);
		await expect(cueText(page)).toHaveCount(0);
		await expect(nativeCaptions(page)).toBeVisible();
		await setTime(page, 8000);
		await page.keyboard.press("ArrowLeft");
		await expect.poll(async () => (await state(page)).ms).toBeLessThan(3100);
		await expect(cueText(page)).toHaveCount(0);
	});
});

test("«всегда»: фраза видна по ходу видео, ← → ↓ без паузы; кнопка дальше — «на слух»", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		await setPower(page, true, "always");
		await expect(
			page.locator('#words-ex-button[aria-pressed="true"]'),
		).toHaveCount(1);
		await setTime(page, 4500);
		await expect(cueText(page)).toHaveText("Second line.");
		await setTime(page, 6300);
		await expect(cueText(page)).toHaveCount(0);

		// ← в «всегда» — на фразу раньше, даже если текущая идёт уже ≥ 0,7 с.
		await setTime(page, 7800);
		await expect(cueText(page)).toHaveText("Third line.");
		await page.keyboard.press("ArrowLeft");
		await expect.poll(() => lastSeek(page)).toBeLessThan(4150);
		expect(await lastSeek(page)).toBeGreaterThanOrEqual(3850);
		await expect(cueText(page)).toHaveText("Second line.");
		// Конец фразы прошёл, а видео играет дальше.
		await expect.poll(async () => (await state(page)).ms).toBeGreaterThan(6300);
		expect((await state(page)).paused).toBe(false);

		// Между второй и третьей фразой → — на третью.
		await setTime(page, 6400);
		await page.keyboard.press("ArrowRight");
		await expect.poll(() => lastSeek(page)).toBeGreaterThanOrEqual(6850);
		expect(await lastSeek(page)).toBeLessThan(7150);
		await expect(cueText(page)).toHaveText("Third line.");
		await setTime(page, 8500);
		await page.keyboard.press("ArrowDown");
		await expect.poll(() => lastSeek(page)).toBeLessThan(7150);
		await expect(cueText(page)).toHaveText("Third line.");
		expect((await state(page)).paused).toBe(false);

		// Пробел в «всегда» — сайту.
		await page.keyboard.press("Space");
		expect(await siteKeys(page)).toContain(" ");

		await setPower(page, true, "hear");
		await expect(cueText(page)).toHaveCount(0);
		// Режим виден на кнопке и вспышкой поверх плеера.
		expect(await powerMode(page)).toBe("hear");
		await expect(
			page.locator("#words-ex-controls").getByTestId("flash"),
		).toHaveText("Words EX: by ear");
	});
});

test("кнопка включает навсегда: другое видео, перезагрузка и новая вкладка — включено", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context);
		await setPower(page, true, "always");
		await page.evaluate(() =>
			(window as unknown as { __navigate: (id: string) => void }).__navigate(
				"e2b",
			),
		);
		await expect.poll(() => logs.join("\n")).toContain("1 фраз для e2b");
		await setTime(page, 2500);
		await expect(cueText(page)).toHaveText("Other video.");

		// Переход сменил адрес: перезагрузка открывает то же видео e2b — и оно включено.
		await page.reload();
		await expect
			.poll(() => logs.filter((l) => l.includes("1 фраз для e2b")).length)
			.toBe(2);
		expect(await isOn(page)).toBe("true");
		await expect(nativeCaptions(page)).toBeHidden();
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.play());
		await setTime(page, 2500);
		await expect(cueText(page)).toHaveText("Other video.");

		// Новая вкладка — тоже включена, в том же режиме (этап 3c).
		const other = await context.newPage();
		await other.goto("https://www.youtube.com/watch?v=e2e");
		await expect(other.locator("#words-ex-button")).toHaveAttribute(
			"data-mode",
			"always",
		);
		// Выключили в одной вкладке — выключилось и в другой.
		await setPower(page, false);
		await expect(other.locator("#words-ex-button")).toHaveAttribute(
			"data-mode",
			"off",
		);
	});
});

// Этап 3c: кнопка без меню — цикл; E — только это видео.
test("кнопка: выкл → «всегда» → «на слух» → выкл, вспышка с режимом, меню нет", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context, false);
		const button = page.locator("#words-ex-button");
		const flash = page.locator("#words-ex-controls").getByTestId("flash");
		await button.click();
		await expect(button).toHaveAttribute("data-mode", "always");
		await expect(flash).toHaveText("Words EX: always");
		await expect.poll(() => logs.join("\n")).toContain("5 фраз для e2e");
		await setTime(page, 4500);
		await expect(cueText(page)).toHaveText("Second line.");

		await button.click();
		await expect(button).toHaveAttribute("data-mode", "hear");
		await expect(flash).toHaveText("Words EX: by ear");
		await expect(cueText(page)).toHaveCount(0);

		await button.click();
		await expect(button).toHaveAttribute("data-mode", "off");
		await expect(flash).toHaveText("Words EX is off");
		await expect(nativeCaptions(page)).toBeVisible();
		await expect(page.locator("#words-ex-controls [role=menu]")).toHaveCount(0);
		// Вспышка гаснет сама.
		await expect(flash).toHaveCount(0, { timeout: 3000 });
	});
});

test("E: цикл только для этого видео — «всегда» → «на слух» → выкл; другое видео и новая вкладка — выключены", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context, false);
		const button = page.locator("#words-ex-button");
		const flash = page.locator("#words-ex-controls").getByTestId("flash");
		// Кнопка и клавиши поднимаются вместе: есть кнопка — E уже ловится.
		await expect(button).toBeAttached();
		await page.keyboard.press("e");
		await expect(button).toHaveAttribute("data-mode", "always");
		await expect(button).toHaveAttribute("data-temporary", "true");
		await expect(flash).toHaveText("Words EX: always · this video only");
		await page.keyboard.press("e");
		await expect(button).toHaveAttribute("data-mode", "hear");
		await expect(flash).toHaveText("Words EX: by ear · this video only");
		await expect.poll(() => logs.join("\n")).toContain("5 фраз для e2e");
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");

		// Перезагрузка того же видео — всё ещё включено.
		await page.reload();
		await expect(button).toHaveAttribute("data-mode", "hear");

		// Другое видео — по общему состоянию: выключено, субтитры не качаем.
		await page.evaluate(() =>
			(window as unknown as { __navigate: (id: string) => void }).__navigate(
				"e2b",
			),
		);
		await expect(button).toHaveAttribute("data-mode", "off");
		await expect(nativeCaptions(page)).toBeVisible();
		const other = await context.newPage();
		await other.goto("https://www.youtube.com/watch?v=e2e");
		await expect(other.locator("#words-ex-button")).toHaveAttribute(
			"data-mode",
			"off",
		);
	});
});

test("E на включённом навсегда — цикл только здесь; кнопка на временном — цикл и навсегда", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true);
		const button = page.locator("#words-ex-button");
		// Навсегда «на слух»: E → выкл только здесь.
		await page.keyboard.press("e");
		await expect(button).toHaveAttribute("data-mode", "off");
		await expect(button).toHaveAttribute("data-temporary", "true");
		await expect(nativeCaptions(page)).toBeVisible();

		// E → «всегда» (только здесь) → «на слух» — снова как у всех.
		await page.keyboard.press("e");
		await expect(button).toHaveAttribute("data-mode", "always");
		await expect(button).toHaveAttribute("data-temporary", "true");
		await page.keyboard.press("e");
		await expect(button).toHaveAttribute("data-mode", "hear");
		await expect(button).toHaveAttribute("data-temporary", "false");

		// Навсегда выкл, E включает только видео, кнопка продолжает цикл уже навсегда.
		await setPower(page, false);
		await page.keyboard.press("e");
		await expect(button).toHaveAttribute("data-mode", "always");
		await expect(button).toHaveAttribute("data-temporary", "true");
		await button.click();
		await expect(button).toHaveAttribute("data-mode", "hear");
		await expect(button).toHaveAttribute("data-temporary", "false");
		const other = await context.newPage();
		await other.goto("https://www.youtube.com/watch?v=e2e");
		await expect(other.locator("#words-ex-button")).toHaveAttribute(
			"data-mode",
			"hear",
		);
	});
});

test("подсказка кнопки — в стиле YouTube: состояние и клавиша E, системной нет, с соседней кнопки не пропадает", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		const button = page.locator("#words-ex-button");
		const tip = page.locator("#words-ex-tooltip");
		expect(await button.getAttribute("title")).toBeNull();
		await button.hover();
		await expect(tip).toBeVisible();
		await expect(
			tip.locator(".ytp-tooltip-bottom-text .ytp-tooltip-text"),
		).toHaveText("Words EX: by ear");
		await expect(
			tip.locator(".ytp-tooltip-bottom-text .ytp-tooltip-keyboard-shortcut"),
		).toHaveText("E");
		// Над кнопкой и в пределах плеера: у края подсказка прижимается к нему, как у YouTube.
		const at = await button.boundingBox();
		const box = await tip.boundingBox();
		const player = await page.locator("#movie_player").boundingBox();
		if (!at || !box || !player) throw new Error("нет размеров");
		expect(box.y + box.height).toBeLessThan(at.y);
		expect(box.x).toBeLessThan(at.x + at.width);
		expect(box.x + box.width).toBeGreaterThan(at.x);
		expect(box.x + box.width).toBeLessThanOrEqual(player.x + player.width);
		await button.click();
		await expect(tip.locator(".ytp-tooltip-text").last()).toHaveText(
			"Words EX is off",
		);
		await page.mouse.move(5, 5);
		await expect(tip).toBeHidden();
		// С соседней кнопки субтитров — подсказка появляется и не пропадает.
		await page.locator(".ytp-subtitles-button").hover();
		await button.hover();
		await page.waitForTimeout(500);
		await expect(tip).toBeVisible();
	});
});

test("кнопка: клик не доходит до плеера, Пробел после клика — сайту", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		await expect(
			page.locator(".ytp-fullscreen-button + #words-ex-button"),
		).toHaveCount(1);
		await setPower(page, true, "hear");
		expect((await state(page)).paused).toBe(false);
		await page.keyboard.press("Space");
		expect(await siteKeys(page)).toContain(" ");

		// YouTube перерисовал панель — кнопка вернулась на место.
		await page.evaluate(() =>
			(
				window as unknown as { __rerenderControls(): void }
			).__rerenderControls(),
		);
		await expect(
			page.locator(".ytp-fullscreen-button + #words-ex-button"),
		).toHaveCount(1);
	});
});

test("полноэкранный режим: кнопка и плашки видны и работают", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		await page.locator(".ytp-fullscreen-button").click();
		await expect
			.poll(() =>
				page.evaluate(() =>
					document.fullscreenElement?.contains(
						document.querySelector("#words-ex-controls"),
					),
				),
			)
			.toBe(true);
		await setPower(page, false);
		await expect(nativeCaptions(page)).toBeVisible();
		await setPower(page, true);
		await expect(nativeCaptions(page)).toBeHidden();
	});
});

// Этап 5: метаданные и кэш субтитров.
test("БД: запись видео и дорожки; перезагрузка — субтитры из кэша, json3 не запрашивается", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const json3: string[] = [];
		context.on("request", (r) => {
			if (r.url().includes("fmt=json3")) json3.push(r.url());
		});
		const { page, logs } = await openFakeYoutube(context);
		await expect
			.poll(() => readDb(context, "videos", "youtube:e2e"))
			.toMatchObject({
				platform: "youtube",
				videoId: "e2e",
				title: "E2E video e2e",
				channel: "E2E channel",
				durationMs: 20_000,
			});
		await expect
			.poll(async () => {
				const track = await readDb(context, "tracks", "youtube:e2e:en.human");
				return (track?.cues as unknown[] | undefined)?.length;
			})
			.toBe(5);
		expect(json3).toHaveLength(1);
		const first = (await readDb(context, "videos", "youtube:e2e"))
			?.lastOpenedAt as number;

		logs.length = 0;
		await page.reload();
		await expect.poll(() => logs.join("\n")).toContain("5 фраз для e2e");
		expect(json3).toHaveLength(1);
		await expect
			.poll(
				async () =>
					(await readDb(context, "videos", "youtube:e2e"))?.lastOpenedAt,
			)
			.toBeGreaterThan(first);

		await page.locator("video").evaluate((v: HTMLVideoElement) => v.play());
		await page.mouse.click(5, 715);
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 1);
	});
});

const TRANSLATION_KEY = "youtube:e2e:en.human:chrome:en-ru:1";

const byCue = async (context: BrowserContext) =>
	(await readDb(context, "translations", TRANSLATION_KEY))?.byCue as
		| Record<string, { ru: string }>
		| undefined;

test("перевод: дорожка переводится в фоне и ложится в кэш; перезагрузка — 0 переводов", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context);
		await expect
			.poll(() => logs.join("\n"))
			.toContain(`перевод youtube:e2e:en.human: из кэша 0, переведено 5`);
		const first = await byCue(context);
		expect(Object.keys(first ?? {})).toHaveLength(5);
		expect(first?.["1"]?.ru).toBe("ru: Second line.");
		expect(await translatedLines(page)).toBe(5);

		logs.length = 0;
		await page.reload();
		await expect
			.poll(() => logs.join("\n"))
			.toContain(`перевод youtube:e2e:en.human: из кэша 5, переведено 0`);
		expect(await translatedLines(page)).toBe(0);
		expect(await byCue(context)).toEqual(first);
	});
});

test("перевод: пакет не скачан — включение кнопкой качает его с прогрессом, потом перевод", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await fakeTranslator(context, "downloadable");
		const { page, logs } = await openFakeYoutube(context, false);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("переводчик en-ru: downloadable");

		// Клик по кнопке — жест: включает и сразу качает пакет, прогресс — плашкой и в подсказке.
		await page.locator("#words-ex-button").click();
		await expect(
			page.locator("#words-ex-controls").getByTestId("download"),
		).toContainText("Downloading");
		await expect.poll(() => translatorStatus(page)).toBe("Translation ready");
		await expect(
			page.locator("#words-ex-controls").getByTestId("download"),
		).toHaveCount(0);
		await expect
			.poll(() => logs.join("\n"))
			.toContain(`перевод youtube:e2e:en.human: из кэша 0, переведено 5`);
		expect(Object.keys((await byCue(context)) ?? {})).toHaveLength(5);
	});
});

test("перевод: пакет не скачан и жеста не было — не качаем и не переводим; «Скачать» на плашке", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await fakeTranslator(context, "downloadable");
		const { page, logs } = await openFakeYoutube(context, false);
		// Включено с прошлого раза (навсегда), но жеста на этой странице не было.
		await storePower(context, { on: true, mode: "hear" });
		await page.reload();
		await expect.poll(() => logs.join("\n")).toContain("5 фраз для e2e");
		await page.waitForTimeout(500);
		expect(await translatedLines(page)).toBe(0);
		expect(await readDb(context, "translations", TRANSLATION_KEY)).toBeNull();
		// Плашка «Скачать» — её кнопка тоже жест; режим не меняется.
		await page
			.locator("#words-ex-controls")
			.getByTestId("download-start")
			.click();
		await expect.poll(() => translatorStatus(page)).toBe("Translation ready");
		await expect.poll(() => translatedLines(page)).toBe(5);
		expect(await powerMode(page)).toBe("hear");
	});
});

test("↑ в «на слух»: перевод показанной фразы, ↑ ещё раз скрывает, новая фраза — без перевода", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context);
		await expect.poll(() => logs.join("\n")).toContain("переведено 5");
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expect(ruText(page)).toHaveCount(0);

		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText("ru: Second line.");
		await expect(ruText(page)).toHaveAttribute("data-look", "open");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveCount(0);

		await page.keyboard.press("ArrowUp");
		await page.keyboard.press("ArrowRight");
		await expect(cueText(page)).toHaveText("Third line.");
		await expect(ruText(page)).toHaveCount(0);
		expect(await siteKeys(page)).not.toContain("ArrowUp");
	});
});

// Этап 35: подсказка по ↑ «на слух». Обещание — фильм не останавливается: считаем паузы и
// перемотки самого `<video>`, а не то, что думает расширение.
// Кадр показывают чуть раньше, чем до него дойдёт `currentTime`: 5999 вместо 6000.
const FRAME_MS = 50;
const watchVideo = (page: Page) =>
	page.locator("video").evaluate(async (v: HTMLVideoElement) => {
		// Событие `seeking` от `setTime` приходит позже самой перемотки: его не считаем.
		while (v.seeking) await new Promise((done) => setTimeout(done, 10));
		const seen = { pauses: 0, seeks: 0 };
		(window as unknown as { __film: typeof seen }).__film = seen;
		v.addEventListener("pause", () => seen.pauses++);
		v.addEventListener("seeking", () => seen.seeks++);
	});
const film = (page: Page) =>
	page.evaluate(
		() =>
			(window as unknown as { __film: { pauses: number; seeks: number } })
				.__film,
	);

// Что говорят сейчас — серая строка под прошлой фразой.
const liveText = (page: Page) => page.getByTestId("live");
// Верх прошлой фразы на экране: её читают, она не должна прыгать.
const topOf = (page: Page) =>
	cueText(page).evaluate((el) => el.getBoundingClientRect().top);
// Карусель доехала: фраза на месте, уехавшей больше нет.
const settled = async (page: Page) => {
	await expect(
		page.locator("#words-ex-overlay :is([data-moving], [data-ghost])"),
	).toHaveCount(0);
};
// Пока перевод готовится, под ним полоса: с ней плашка выше. Место меряем после.
const translatedAll = (logs: string[], n: number) =>
	expect
		.poll(() => logs.join("\n"), { timeout: 30_000 })
		.toContain(`переведено ${n}`);

test("Э35, ↑: прошлая фраза с переводом, под ней — что говорят сейчас; прошлая стоит на месте; ни паузы, ни перемотки; фраза в дневнике", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, logs } = await openFakeYoutube(context);
		await translatedAll(logs, 5);
		await setTime(page, 6200);
		await watchVideo(page);
		await page.keyboard.press("ArrowUp");
		await expect(cueText(page)).toHaveText(["Second line."]);
		await expect(ruText(page)).toHaveText(["ru: Second line."]);
		await expect(liveText(page)).toHaveCount(0);
		const top = await topOf(page);
		for (const [text, ms] of [
			["Third line.", 7000],
			["Fourth line.", 10_000],
		] as const) {
			await expect(liveText(page)).toHaveText([text], { timeout: 10_000 });
			expect((await state(page)).ms).toBeGreaterThanOrEqual(ms - FRAME_MS);
			// Вторую читают на том же месте; перевод — только у неё.
			await expect(cueText(page)).toHaveText(["Second line."]);
			await expect(ruText(page)).toHaveText(["ru: Second line."]);
			expect(await topOf(page)).toBeCloseTo(top, 0);
		}
		// Срок вышел, а четвёртую ещё говорят: текст уходит после неё.
		await expect(cueText(page)).toHaveCount(0, { timeout: 10_000 });
		await expect(liveText(page)).toHaveCount(0);
		const after = await state(page);
		expect(after.ms).toBeGreaterThanOrEqual(12_000 - FRAME_MS);
		expect(after.paused).toBe(false);
		expect(await film(page)).toEqual({ pauses: 0, seeks: 0 });
		expect(await siteKeys(page)).not.toContain("ArrowUp");

		await expect.poll(() => peekCounts(context)).toEqual({ "Second line.": 1 });
		const panel = await openEpisodePanel(context, id, "youtube:e2e");
		await expect(panel.getByTestId("peek-text")).toHaveText(["Second line."]);
	});
});

test("Э35, ↑ посреди фразы: крупно прошлая; ещё раз ↑ — фраза раньше вместо неё; ↓ — к той, что говорят сейчас; ← — подсмотр с паузой", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context);
		await translatedAll(logs, 5);
		await setTime(page, 7300);
		await page.keyboard.press("ArrowUp");
		await expect(cueText(page)).toHaveText(["Second line."]);
		await expect(liveText(page)).toHaveText(["Third line."]);
		await page.keyboard.press("ArrowUp");
		await expect(cueText(page)).toHaveText(["First line."]);
		await expect(ruText(page)).toHaveText(["ru: First line."]);
		await expect(liveText(page)).toHaveText(["Third line."]);
		await page.keyboard.press("ArrowDown");
		await expect(cueText(page)).toHaveText(["Third line."]);
		await expect(ruText(page)).toHaveText(["ru: Third line."]);
		await expect(liveText(page)).toHaveCount(0);
		expect((await state(page)).paused).toBe(false);
		await page.keyboard.press("ArrowUp");
		await page.keyboard.press("ArrowUp");
		await expect(cueText(page)).toHaveText(["First line."]);
		await page.keyboard.press("ArrowLeft");
		await expectPausedAtEnd(page, 0);
		await expect(cueText(page)).toHaveText(["First line."]);
		await expect(ruText(page)).toHaveText(["ru: First line."]);
		await expect(liveText(page)).toHaveCount(0);
	});
});

// Где фразы в середине пути: анимации останавливаем на `ms` и смотрим центры — px от центра плеера.
const midway = (page: Page, ms: number) =>
	page.evaluate((at) => {
		const root = document.querySelector("#words-ex-overlay")?.shadowRoot;
		const player = document.getElementById("movie_player");
		if (!root || !player) throw new Error("нет плеера");
		for (const a of root.getAnimations())
			if (!(a instanceof CSSAnimation) && !(a instanceof CSSTransition)) {
				a.pause();
				a.currentTime = at;
			}
		const box = player.getBoundingClientRect();
		const x = (el: Element | null | undefined) => {
			if (!el) return null;
			const { left, width } = el.getBoundingClientRect();
			return Math.round(left + width / 2 - box.left - box.width / 2);
		};
		const seen = {
			comes: x(root.querySelector(".cue:not([data-ghost]) .lines")),
			leaves: x(root.querySelector(".cue[data-ghost] .lines")),
			live: x(root.querySelector(".live")),
		};
		for (const a of root.getAnimations())
			if (!(a instanceof CSSAnimation) && !(a instanceof CSSTransition))
				a.finish();
		return seen;
	}, ms);

test("Э35, карусель: ↑ — фраза уезжает вправо, ранняя приезжает слева; ↓ — уезжает влево; строка под ней стоит", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context);
		await translatedAll(logs, 5);
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
		await setTime(page, 7300);
		// Замедляем движение: иначе на занятой машине карусель доедет до замера.
		const cdp = await context.newCDPSession(page);
		await cdp.send("Animation.enable");
		const pace = (playbackRate: number) =>
			cdp.send("Animation.setPlaybackRate", { playbackRate });
		await pace(0.05);
		const turn = async (key: string) => {
			await page.keyboard.press(key);
			await expect(page.locator("#words-ex-overlay [data-moving]")).toHaveCount(
				1,
			);
			return midway(page, 120);
		};
		// Первое ↑: прошлая приезжает слева, уезжать нечему.
		const first = await turn("ArrowUp");
		expect(first.comes).toBeLessThan(-30);
		expect(first.leaves).toBeNull();
		expect(first.live).toBe(0);
		await settled(page);
		const back = await turn("ArrowUp");
		expect(back.comes).toBeLessThan(-30);
		expect(back.leaves).toBeGreaterThan(30);
		expect(back.live).toBe(0);
		await settled(page);
		await expect(cueText(page)).toHaveText(["First line."]);
		// ↓: прежняя — влево, а та, что говорят сейчас, поднимается снизу и вбок не едет.
		const forward = await turn("ArrowDown");
		expect(forward.comes).toBe(0);
		expect(forward.leaves).toBeLessThan(-30);
		await settled(page);
		await expect(cueText(page)).toHaveText(["Third line."]);
		await pace(1);
		// Нажали быстро несколько раз: в конце одна фраза на своём месте.
		for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowUp");
		await settled(page);
		await expect(cueText(page)).toHaveText(["First line."]);
		expect((await midway(page, 0)).comes).toBe(0);
	});
});

/** Летящие слова: верх и кегль на глаз — px экрана. */
const flying = (page: Page) =>
	page.evaluate(() => {
		const root = document.querySelector("#words-ex-overlay")?.shadowRoot;
		const box = (el: Element | null | undefined) =>
			el?.getBoundingClientRect() ?? null;
		const words = [
			...(root?.querySelectorAll(
				".cue[data-ghost] > :is(.lines, .live) > span",
			) ?? []),
		];
		const first = box(words[0]?.querySelector(".w"));
		const seen = (el: Element | null | undefined) =>
			el ? Number(getComputedStyle(el).opacity) : null;
		return {
			text: words.map((w) => w.textContent),
			first: first && {
				left: first.left,
				top: first.top,
				height: first.height,
			},
			big: seen(root?.querySelector(".cue:not([data-ghost]) .lines")),
			small: seen(root?.querySelector(".cue:not([data-ghost]) .live")),
		};
	});
const firstWord = (page: Page, row: ".lines" | ".live") =>
	page.evaluate((selector) => {
		const word = document
			.querySelector("#words-ex-overlay")
			?.shadowRoot?.querySelector(`.cue:not([data-ghost]) ${selector} .w`);
		if (!word) throw new Error("нет слова");
		const { left, top, height } = word.getBoundingClientRect();
		return { left, top, height };
	}, row);

test("Э35, ↓: нижняя строка поднимается на место крупной, ↑ — опускается обратно; слова не гаснут и не прыгают", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context);
		await translatedAll(logs, 5);
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
		await setTime(page, 7300);
		await page.keyboard.press("ArrowUp");
		await settled(page);
		const cdp = await context.newCDPSession(page);
		await cdp.send("Animation.enable");
		const pace = (playbackRate: number) =>
			cdp.send("Animation.setPlaybackRate", { playbackRate });
		const near = (
			a: { left: number; top: number; height: number } | null,
			b: { left: number; top: number; height: number },
			px: number,
		) => {
			if (!a) throw new Error("слова не летят");
			for (const side of ["left", "top", "height"] as const)
				expect(Math.abs(a[side] - b[side]), side).toBeLessThan(px);
		};
		for (const [key, from, to] of [
			["ArrowDown", ".live", ".lines"],
			["ArrowUp", ".lines", ".live"],
		] as const) {
			const start = await firstWord(page, from);
			await pace(0.01);
			await page.keyboard.press(key);
			const early = await flying(page);
			expect(early.text).toEqual(["Third", "line", "."]);
			near(early.first, start, 3);
			// Настоящая строка на это время не видна: слово на экране одно.
			expect(to === ".lines" ? early.big : early.small).toBe(0);
			const end = await firstWord(page, to);
			expect(Math.abs(end.top - start.top)).toBeGreaterThan(15);
			// У самого конца летящее слово — ровно на своём месте.
			await page.evaluate(() => {
				const root = document.querySelector("#words-ex-overlay")?.shadowRoot;
				for (const a of root?.getAnimations() ?? []) {
					a.pause();
					a.currentTime = Number(a.effect?.getComputedTiming().endTime) - 0.1;
				}
			});
			near((await flying(page)).first, end, 1);
			await page.evaluate(() => {
				const root = document.querySelector("#words-ex-overlay")?.shadowRoot;
				for (const a of root?.getAnimations() ?? []) a.finish();
			});
			await pace(1);
			await settled(page);
			const landed = await flying(page);
			expect(landed.text).toEqual([]);
			expect(landed.big).toBe(1);
		}
		await expect(cueText(page)).toHaveText(["Second line."]);
		await expect(liveText(page)).toHaveText(["Third line."]);
		// Нажали, пока летит: в конце всё на местах.
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowUp");
		await page.keyboard.press("ArrowDown");
		await settled(page);
		await expect(cueText(page)).toHaveText(["Third line."]);
		await expect(ruText(page)).toHaveText(["ru: Third line."]);
		expect((await flying(page)).big).toBe(1);
	});
});

test("< и >: на 5 с назад и вперёд на любой раскладке, вспышка; Shift+> и выключенное расширение — сайту", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		const flash = page.locator("#words-ex-controls").getByTestId("flash");
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
		await expect(flash).toHaveCount(0, { timeout: 10_000 });
		await setTime(page, 7300);
		await page.keyboard.press("ArrowUp");
		await expect(cueText(page)).toHaveText("Second line.");
		await page.keyboard.press("Comma");
		await expect(flash).toHaveText("−5 s");
		await expect
			.poll(async () => Math.round((await state(page)).ms))
			.toBe(2300);
		await expect(cueText(page)).toHaveCount(0);
		await page.keyboard.press("Period");
		await page.keyboard.press("Period");
		await expect(flash).toHaveText("+10 s");
		await expect
			.poll(async () => Math.round((await state(page)).ms))
			.toBe(12_300);
		expect((await state(page)).paused).toBe(true);
		expect(await siteKeys(page)).not.toContain(",");
		expect(await siteKeys(page)).not.toContain(".");
		await page.keyboard.press("Shift+Period");
		expect(await siteKeys(page)).toContain(">");
		await setPower(page, false);
		await page.keyboard.press("Comma");
		expect(await siteKeys(page)).toContain(",");
		expect(Math.round((await state(page)).ms)).toBe(12_300);
	});
});

test("Э35, ↑: слова нижней строки светлеют, когда их говорят, и без точных времён; прошлая вся светлая", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
		await setTime(page, 7050);
		await page.keyboard.press("ArrowUp");
		await expect(liveText(page)).toHaveText("Third line.");
		await expect(liveText(page).locator(".w[data-ahead]")).toHaveText(["line"]);
		await expect(cueText(page).locator(".w[data-ahead]")).toHaveCount(0);
		await setTime(page, 8000);
		await expect(liveText(page).locator(".w[data-ahead]")).toHaveCount(0);
	});
});

// Оформление со снимка пользователя (27.12.2026): Netflix 36 px без подложки, плеер 1075×605.
// Первая проба в нём заняла 47 % высоты кадра и закрыла лицо.
const SHOT_STYLE = {
	cue: { size: 36, font: "netflix", color: "#ffffff" },
	ru: { size: 17, font: "system", color: "#ffe9a8" },
	plate: "outline",
};
/** Подсказка глазами: верх, низ и кегль каждого текста, плеер — px. */
const hintLook = (page: Page) =>
	page.evaluate(() => {
		const root = document.querySelector("#words-ex-overlay")?.shadowRoot;
		const player = document.getElementById("movie_player");
		const look = (selector: string) => {
			const el = root?.querySelector(selector);
			if (!el) return null;
			const { top, bottom, left, right } = el.getBoundingClientRect();
			const { fontSize, lineHeight, paddingTop } = getComputedStyle(el);
			const text = bottom - top - 2 * Number.parseFloat(paddingTop);
			return {
				...{ top, bottom, left, right, text: el.textContent },
				size: Number.parseFloat(fontSize),
				rows: Math.round(text / Number.parseFloat(lineHeight)),
			};
		};
		const [asked, ru, live] = [look(".lines"), look(".ru"), look(".live")];
		if (!asked || !ru || !live || !player) throw new Error("нет подсказки");
		return { asked, ru, live, player: player.getBoundingClientRect().toJSON() };
	});

test("Э35, ↑: настоящие автосубтитры в оформлении пользователя — не выше четверти кадра, прошлая крупнее текущей и не прыгает", async () => {
	test.setTimeout(90_000);
	await withExtension(BUILD_DIR, async (context) => {
		await storeSettings(context, { [SUBTITLE_STYLE_KEY]: SHOT_STYLE });
		const { page, logs } = await openFakeYoutube(context, false, LINES);
		await page.setViewportSize({ width: 1200, height: 800 });
		await playerSize(page, 1075, 605);
		await setPower(page, true);
		await translatedAll(logs, REAL_PHRASES.length);
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
		const last = REAL_PHRASES.length - 1;
		for (let k = 1; k < last; k += 9) {
			const [asked, live] = [REAL_PHRASES[k - 1], REAL_PHRASES[k]];
			if (!asked || !live) throw new Error("нет фразы");
			// Прошлую подсказку убирает перемотка.
			await setTime(page, (live.startMs + 9000) % 18_000);
			await expect(cueText(page)).toHaveCount(0);
			await setTime(page, live.startMs + 4);
			await expect
				.poll(async () => Math.round((await state(page)).ms - live.startMs))
				.toBe(4);
			await page.keyboard.press("ArrowUp");
			await expect(liveText(page)).toHaveText(live.text);
			const look = await hintLook(page);
			expect(look.asked.text).toBe(asked.text);
			const { top, height, left, right, bottom } = look.player;
			const share = (look.live.bottom - look.asked.top) / height;
			expect(share, asked.text).toBeLessThan(0.25);
			expect(look.asked.top - top, asked.text).toBeGreaterThan(height * 0.6);
			expect(look.live.bottom).toBeLessThan(bottom);
			// Порядок: прошлая, её перевод, текущая — и друг на друга не заходят.
			expect(look.ru.top).toBeGreaterThanOrEqual(look.asked.bottom);
			expect(look.live.top).toBeGreaterThan(look.ru.bottom);
			expect(look.asked.size / look.live.size).toBeCloseTo(1.5, 1);
			expect(look.asked.rows, asked.text).toBeLessThanOrEqual(2);
			expect(look.live.rows, live.text).toBe(1);
			expect(look.live.left).toBeGreaterThanOrEqual(left);
			expect(look.live.right).toBeLessThanOrEqual(right);
			// Пошла следующая: сменилась только нижняя строка.
			const next = REAL_PHRASES[k + 1];
			if (!next) continue;
			await setTime(page, next.startMs + 4);
			await expect(liveText(page)).toHaveText(next.text);
			const then = await hintLook(page);
			expect(then.asked.text).toBe(asked.text);
			expect(then.asked.top).toBe(look.asked.top);
			expect(then.live.top).toBe(look.live.top);
		}
	});
});

test("Э35, ↑: длинная текущая фраза в узком плеере — вниз второй строкой; прошлая стоит", async () => {
	const size = (i: number) => REAL_PHRASES[i]?.text.length ?? 0;
	const long = REAL_PHRASES.findIndex(
		(_, i) => size(i) > 78 && size(i - 1) < 40,
	);
	const [asked, live] = [REAL_PHRASES[long - 2], REAL_PHRASES[long]];
	const between = REAL_PHRASES[long - 1];
	if (!asked || !live || !between) throw new Error("нет фразы");
	await withExtension(BUILD_DIR, async (context) => {
		await storeSettings(context, { [SUBTITLE_STYLE_KEY]: SHOT_STYLE });
		const { page, logs } = await openFakeYoutube(context, false, LINES);
		await playerSize(page, 640, 360);
		await setPower(page, true);
		await translatedAll(logs, REAL_PHRASES.length);
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
		await setTime(page, between.startMs + 4);
		await page.keyboard.press("ArrowUp");
		await expect(liveText(page)).toHaveText(between.text);
		const before = await hintLook(page);
		await setTime(page, live.startMs + 4);
		await expect(liveText(page)).toHaveText(live.text);
		const after = await hintLook(page);
		expect([before.live.rows, after.live.rows]).toEqual([1, 2]);
		expect(after.asked.text).toBe(asked.text);
		expect(after.asked.top).toBe(before.asked.top);
		expect(after.live.top).toBe(before.live.top);
		expect(after.live.bottom).toBeLessThanOrEqual(after.player.bottom);
	});
});

test("Э35, ↑: мышь на словах прошлой и текущей фразы — пауза и перевод слова, ушла — фильм дальше", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true, WORDS_VIDEO);
		await setTime(page, 3200);
		await page.keyboard.press("ArrowUp");
		await expect(cueText(page)).toHaveText("Tyler ran away.");
		await expect(liveText(page)).toContainText("Is a test", {
			timeout: 10_000,
		});
		const meaning = popup(page).locator(".ru-word").first();
		await watchVideo(page);
		await word(page, "ran").hover();
		await expect.poll(async () => (await state(page)).paused).toBe(true);
		await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
		await expect(meaning).toHaveText("бегать");
		// От прошлой фразы к текущей мышь идёт через щель между ними: фильм не дёргается.
		const to = await word(page, "test").boundingBox();
		if (!to) throw new Error("нет слова");
		await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
			steps: 25,
		});
		// Слово текущей фразы: у неё свои номера слов, попап — её.
		await expect(popup(page)).toHaveAttribute("data-word", "test");
		await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
		await expect(meaning).not.toHaveText("бегать");
		expect(await film(page)).toEqual({ pauses: 1, seeks: 0 });
		// «+» сохраняет слово с его фразой, а не с прошлой.
		await add(page).click();
		await expect(added(page)).toBeVisible();
		expect((await readWords(context))[0]).toMatchObject({
			term: "test",
			example: expect.stringContaining("Is a test."),
		});
		// Протяжка по текущей фразе выделяет её слова, а не слова прошлой с теми же номерами.
		await word(page, "Is").hover();
		await page.mouse.down();
		await word(page, "test").hover();
		await page.mouse.up();
		await expect(popup(page)).toHaveAttribute("data-word", "Is a test");
		await leaveCue(page);
		await expect.poll(async () => (await state(page)).paused).toBe(false);
		await expect(cueText(page)).toHaveCount(0, { timeout: 10_000 });
	});
});

test("Э35, ↑ ещё раз: слова новой фразы живые — сохранённое зелёное; в серой строке цвета нет", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
		await setTime(page, 6200);
		await page.keyboard.press("ArrowUp");
		await expect(cueText(page)).toHaveText("They run every day.");
		await saveWord(page, "run");
		await expect(savedWords(page)).toHaveText(["run"]);
		await leaveCue(page);
		await page.keyboard.press("ArrowUp");
		await settled(page);
		await expect(cueText(page)).toHaveText("Tyler ran away.");
		await expect(liveText(page)).toHaveText("They run every day.");
		await expect(savedWords(page)).toHaveText(["ran"]);
		await word(page, "away").hover();
		await expect(popup(page)).toHaveAttribute("data-word", "away");
		// Мышь ушла на текущую фразу — цвет прошлой на месте.
		await word(page, "every").hover();
		await expect(popup(page)).toHaveAttribute("data-word", "every");
		await expect(savedWords(page)).toHaveText(["ran"]);
	});
});

test("Э35, ↑: плашку тащат — идёт за мышью, без прыжка на место строки под ней", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context, true, WORDS_VIDEO);
		await translatedAll(logs, 5);
		// Двойник плеера низкий: плашка сразу у верха, вверх её не сдвинуть.
		await page.locator("video").evaluate((v: HTMLVideoElement) => {
			v.style.height = "560px";
		});
		await setTime(page, 3200);
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toBeVisible();
		await settled(page);
		const ru = await ruText(page).boundingBox();
		if (!ru) throw new Error("нет перевода");
		const [x, y] = [ru.x + ru.width / 2, ru.y + ru.height / 2];
		// Мышь на тексте — фильм стоит, новых строк не будет.
		await page.mouse.move(x, y);
		await expect.poll(async () => (await state(page)).paused).toBe(true);
		const before = await cueBox(page);
		await page.mouse.down();
		await page.mouse.move(x - 100, y - 60, { steps: 8 });
		await page.mouse.up();
		await expect
			.poll(async () => {
				const now = await cueBox(page);
				return [now.x - before.x, now.y - before.y].map(Math.round);
			})
			.toEqual([-100, -60]);
	});
});

test("настройка «пауза после фразы»: снята в панели — ← ← повторяют с текстом только ту фразу, к которой пришли, фильм не встаёт", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openFakeYoutube(context);
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await panel.getByRole("tab", { name: "Settings" }).click();
		await expect(panel.getByTestId("phrase-pause")).toBeChecked();
		await panel.getByTestId("phrase-pause").uncheck();
		await waitStored(panel, { "words-ex:phrase-pause": false });
		await panel.close();
		await page.bringToFront();
		await setTime(page, 8500);
		await watchVideo(page);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Third line.");
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		// Третья — снова на слух, хотя мотали с неё.
		await expect(cueText(page)).toHaveCount(0, { timeout: 10_000 });
		await expect
			.poll(async () => (await state(page)).ms, { timeout: 10_000 })
			.toBeGreaterThan(10_500);
		await expect(cueText(page)).toHaveCount(0);
		expect(await film(page)).toEqual({ pauses: 0, seeks: 2 });
		await expect
			.poll(() => peekCounts(context))
			.toEqual({ "Third line.": 1, "Second line.": 1 });
	});
});

test("выключено: ↑ уходит сайту", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, false);
		await page.keyboard.press("ArrowUp");
		await expect.poll(() => siteKeys(page)).toContain("ArrowUp");
	});
});

test("«всегда»: способ показа из «Настроек» — размыт по умолчанию, открыт, скрыт до ↑; вкладка подхватывает на лету", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const pickDisplay = async (_: Page, display: "open" | "hidden") => {
			await chooseDisplay(context, id, display);
			await page.bringToFront();
		};
		const { page, logs } = await openFakeYoutube(context, false);
		await setPower(page, true, "always");
		await expect.poll(() => logs.join("\n")).toContain("переведено 5");
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
		await setTime(page, 4500);
		await expect(cueText(page)).toHaveText("Second line.");

		// По умолчанию — размыт; ↑ раскрывает.
		await expect(ruText(page)).toHaveAttribute("data-look", "blur");
		await expect(ruText(page)).toHaveText("ru: Second line.");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveAttribute("data-look", "open");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveAttribute("data-look", "blur");

		await pickDisplay(page, "open");
		await expect(ruText(page)).toHaveAttribute("data-look", "open");

		await pickDisplay(page, "hidden");
		await expect(ruText(page)).toHaveCount(0);
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText("ru: Second line.");
		// Следующая строка — снова скрыта.
		await setTime(page, 7500);
		await expect(cueText(page)).toHaveText("Third line.");
		await expect(ruText(page)).toHaveCount(0);

		await page.reload();
		await expect.poll(() => logs.join("\n")).toContain("из кэша 5");
		// Способ «скрыт» держится: фраза есть, перевода под ней нет.
		await page.locator("video").evaluate((v: HTMLVideoElement) => {
			v.muted = true;
			return v.play();
		});
		await setTime(page, 4500);
		await expect(cueText(page)).toHaveText("Second line.");
		await expect(ruText(page)).toHaveCount(0);
	});
});

test("↑ до перевода фразы — «Translating…» с полосой, потом перевод сам", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await context.addInitScript(() =>
			localStorage.setItem("words-ex:fake-delay", "1500"),
		);
		const { page } = await openFakeYoutube(context);
		await setTime(page, 2900);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("First line.");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toContainText("Translating…");
		await expect(ruText(page)).toHaveAttribute("data-look", "note");
		// Полоса — доля переведённых фраз серии (этап 27).
		await expect(
			page.locator('[data-testid="translation"] [role="progressbar"]'),
		).toBeVisible();
		await expect(page.getByTestId("translation-pct")).toHaveText(/^\d+%$/);
		// Пачка из 5 строк по 1,5 с — ~7,5 с; под нагрузкой полного прогона — дольше.
		await expect(ruText(page)).toHaveText("ru: First line.", {
			timeout: 20_000,
		});
	});
});

test("правый Shift: пауза и продолжение в «на слух» и «всегда», подсмотр продолжает как Пробел", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		const paused = async () => (await state(page)).paused;
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expectPausedAtEnd(page, 1);

		// Пауза подсмотра — дальше со скрытой фразой.
		await page.keyboard.press("ShiftRight");
		await expect(cueText(page)).toHaveCount(0);
		await expect.poll(paused).toBe(false);

		// Обычный просмотр «на слух»: пауза, потом дальше.
		await page.keyboard.press("ShiftRight");
		await expect.poll(paused).toBe(true);
		await expect(cueText(page)).toHaveCount(0);
		await page.keyboard.press("ShiftRight");
		await expect.poll(paused).toBe(false);

		// Фраза подсмотра звучит — пауза сразу, фраза видна. 8000 — 1 с от начала: ← берёт её же.
		await setTime(page, 8000);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Third line.");
		await page.keyboard.press("ShiftRight");
		await expect.poll(paused).toBe(true);
		expect((await state(page)).ms).toBeLessThan(8800);
		await expect(cueText(page)).toHaveText("Third line.");

		// «Всегда»: пауза и продолжение.
		await page.keyboard.press("ShiftRight");
		await expect.poll(paused).toBe(false);
		await setPower(page, true, "always");
		await page.keyboard.press("ShiftRight");
		await expect.poll(paused).toBe(true);
		await page.keyboard.press("ShiftRight");
		await expect.poll(paused).toBe(false);
	});
});

// Этап 7b: Claude через фон; API Anthropic подделан в контексте (`fakeClaudeApi`).
const CLAUDE_TRANSLATION = "youtube:e2e:en.human:anthropic:claude-haiku-5-5:3";
const TEST_KEY = "sk-ant-e2e-0000";

test("Claude: подготовка и перевод с идиомами ложатся в кэш; ↑ показывает его; перезагрузка — 0 запросов к API", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context);
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { page, logs } = await openFakeYoutube(context);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2e:en.human: из кэша 0, переведено 5");
		expect(api).toEqual({
			prepare: 1,
			batch: 1,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
		const row = await readDb(context, "translations", CLAUDE_TRANSLATION);
		expect(row?.synopsis).toBe("Тестовое видео.");
		const cues = row?.byCue as Record<
			string,
			{ ru: string; idioms: unknown[] }
		>;
		expect(cues["1"]).toEqual({
			ru: "claude: Second line.",
			idioms: [{ tokens: [0, 1], expr: "Second line.", meaning: "идиома" }],
		});
		// Встроенный переводчик не звали.
		expect(await translatedLines(page)).toBe(0);
		expect(await translatorStatus(page)).toBe("Translation: Claude Haiku 5.5");

		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText("claude: Second line.");

		logs.length = 0;
		await page.reload();
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2e:en.human: из кэша 5, переведено 0");
		expect(api).toEqual({
			prepare: 1,
			batch: 1,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
	});
});

test("Claude: мусор вместо JSON — повтор пачки, перевод всё равно есть", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context, { garbage: 1 });
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { logs } = await openFakeYoutube(context);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("из кэша 0, переведено 5");
		expect(api.batch).toBe(2);
	});
});

test("Claude без ключа: ↑ — «нужен ключ», запросов нет, Chrome не переводит", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context);
		await chooseProvider(context, id, "anthropic");
		const { page } = await openFakeYoutube(context);
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText(
			"Translation: Anthropic key needed in Settings",
		);
		expect(await translatorStatus(page)).toBe(
			"Translation: Anthropic key needed in Settings",
		);
		expect(api).toEqual({
			prepare: 0,
			batch: 0,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
		expect(await translatedLines(page)).toBe(0);
	});
});

test("смена провайдера на лету: Chrome → Claude на открытой вкладке", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context);
		const { page, logs } = await openFakeYoutube(context);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("из кэша 0, переведено 5");
		expect(await translatedLines(page)).toBe(5);

		logs.length = 0;
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("из кэша 0, переведено 5");
		expect(api.batch).toBe(1);
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText("claude: Second line.");
	});
});

test("Claude: ключ отвергнут (401) — в меню «ключ не подошёл», остальные пачки не шлём", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context, { status: 401 });
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { page } = await openFakeYoutube(context);
		await expect
			.poll(() => translatorStatus(page))
			.toBe("Translation: the Anthropic key didn’t work");
		expect(api.batch).toBe(1);
	});
});

// Этап 8: вопрос о платном переводе; переведённая серия не спрашивает. С этапа 3c меню нет —
// вопрос только плашкой, и кнопка не открывает поверх неё ничего.
test("Claude, «спрашивать»: вопрос плашкой и в подсказке кнопки; «да» — перевод; перезагрузка — без вопроса и 0 запросов", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context);
		await chooseProvider(context, id, "anthropic", TEST_KEY, { ask: true });
		const { page, logs } = await openFakeYoutube(context);
		const ask = page.locator("#words-ex-controls").getByTestId("confirm");
		await expect(ask).toBeVisible();
		// Правый нижний угол, прямо над панелью YouTube (27j: замер, а не постоянная высота).
		const gap = await ask.evaluate((el) => {
			const panel = document.querySelector(".ytp-chrome-bottom");
			if (!panel) return null;
			return (
				panel.getBoundingClientRect().top - el.getBoundingClientRect().bottom
			);
		});
		expect(gap).not.toBeNull();
		expect(gap).toBeGreaterThanOrEqual(10);
		expect(gap).toBeLessThanOrEqual(20);
		expect(await translatorStatus(page)).toBe(
			"Translate the episode with Claude Haiku 5.5? ≈ 1K tokens, < $0.01",
		);
		expect(api).toEqual({
			prepare: 0,
			batch: 0,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
		await ask.getByTestId("confirm-yes").click();
		await expect(ask).toHaveCount(0);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2e:en.human: из кэша 0, переведено 5");
		expect(api).toEqual({
			prepare: 1,
			batch: 1,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
		expect(await translatedLines(page)).toBe(0);

		logs.length = 0;
		await page.reload();
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2e:en.human: из кэша 5, переведено 0");
		await expect(ask).toHaveCount(0);
		expect(api).toEqual({
			prepare: 1,
			batch: 1,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
	});
});

test("настройки: «спрашивать» включено по умолчанию, снятое — сразу и после перезагрузки", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await panel.getByRole("tab", { name: "Settings" }).click();
		await expect(panel.getByTestId("paid-confirm")).toBeChecked();
		await panel.getByTestId("paid-confirm").uncheck();
		await waitStored(panel, { "words-ex:paid-confirm": false });
		await panel.reload();
		await panel.getByRole("tab", { name: "Settings" }).click();
		await expect(panel.getByTestId("paid-confirm")).not.toBeChecked();
	});
});

// Этап 8b: таблица `usage` и панель «Серия».
test("usage: строка на каждый запрос к Claude; панель «Серия» — субтитры, прогресс, токены и цена; перезагрузка — новых строк нет", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context);
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { page, logs } = await openFakeYoutube(context);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2e:en.human: из кэша 0, переведено 5");
		await expect
			.poll(async () => (await readUsage(context, "youtube:e2e")).length)
			.toBe(api.prepare + api.batch);
		const rows = await readUsage(context, "youtube:e2e");
		expect(rows.map((r) => r.kind).sort()).toEqual(["batch", "prepare"]);
		expect(rows[0]).toMatchObject({
			provider: "anthropic",
			model: "claude-haiku-5-5",
			tokensIn: 100,
			tokensOut: 50,
		});

		const panel = await openEpisodePanel(context, id, "youtube:e2e");
		await expect(panel.getByTestId("episode-title")).toContainText(
			"E2E video e2e",
		);
		await expect(panel.getByTestId("episode-subtitles")).toHaveText(
			"5 lines, en.human",
		);
		await expect(panel.getByTestId("episode-translation")).toHaveText(
			"Claude Haiku 5.5: 5 of 5 — done",
		);
		// 2 запроса по 100 + 50 токенов: (200 × 0,1 + 100 × 0,5) / 1M ≈ $0,0001.
		await expect(panel.getByTestId("episode-cost")).toHaveText(
			"2 requests: in 200, out 100 tokens, ≈ $0.0001",
		);

		logs.length = 0;
		await page.reload();
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2e:en.human: из кэша 5, переведено 0");
		expect(await readUsage(context, "youtube:e2e")).toHaveLength(2);
		await expect(panel.getByTestId("episode-cost")).toHaveText(
			"2 requests: in 200, out 100 tokens, ≈ $0.0001",
		);
	});
});

test("панель «Серия» обновляется сама: ждёт ответа → «да» на плеере → прогресс и цена", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await fakeClaudeApi(context);
		await chooseProvider(context, id, "anthropic", TEST_KEY, { ask: true });
		const { page } = await openFakeYoutube(context);
		const panel = await openEpisodePanel(context, id, "youtube:e2e");
		await expect(panel.getByTestId("episode-translation")).toHaveText(
			/^awaiting your answer: Claude Haiku 5\.5, ≈ 1K tokens/,
		);
		await expect(panel.getByTestId("episode-cost")).toHaveText(
			"no requests to the paid translator",
		);

		await page.locator("#words-ex-controls").getByTestId("confirm-yes").click();
		await expect(panel.getByTestId("episode-translation")).toHaveText(
			"Claude Haiku 5.5: 5 of 5 — done",
		);
		await expect(panel.getByTestId("episode-cost")).toContainText("2 requests");

		await setPower(page, false);
		await expect(panel.getByTestId("episode-subtitles")).toHaveText(
			"Words EX is off in this tab",
		);
	});
});

test("панель «Серия» без видео — подсказка", async () => {
	await withExtension(BUILD_DIR, async (_context, id) => {
		const panel = await _context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await expect(panel.getByTestId("episode-empty")).toBeVisible();
	});
});

test("крестик на вопросе о платном переводе выключает только это видео: плашки нет, запросов нет; другое видео — включено", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context);
		await chooseProvider(context, id, "anthropic", TEST_KEY, { ask: true });
		const { page } = await openFakeYoutube(context);
		const ask = page.locator("#words-ex-controls").getByTestId("confirm");
		await ask.getByTestId("confirm-close").click();
		await expect(ask).toHaveCount(0);
		expect(await isOn(page)).toBe("false");
		// Выключено — сайт работает как обычно: родные субтитры на месте.
		await expect(page.locator(".ytp-caption-window-container")).toBeVisible();
		await page.waitForTimeout(500);
		expect(api).toEqual({
			prepare: 0,
			batch: 0,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
		expect(await translatedLines(page)).toBe(0);
		await expect(page.locator("#words-ex-button")).toHaveAttribute(
			"data-temporary",
			"true",
		);

		// Другое видео живёт по общему состоянию: снова включено и спрашивает.
		await page.evaluate(() =>
			(window as unknown as { __navigate: (id: string) => void }).__navigate(
				"e2b",
			),
		);
		await expect.poll(() => isOn(page)).toBe("true");
		await expect(ask).toBeVisible();
	});
});

// Этап 9: отказы, лимиты, офлайн. Запасной перевод — подделка Chrome (`ru: <строка>`).
type CueRow = { ru: string; idioms: unknown[]; fallback?: string };

const claudeCues = async (context: BrowserContext) =>
	((await readDb(context, "translations", CLAUDE_TRANSLATION))?.byCue ??
		{}) as Record<string, CueRow>;

// Пачки по 2 фразы: в двойнике 5 фраз — 3 пачки, есть «посреди серии».
const smallBatches = (context: BrowserContext) =>
	context.addInitScript(() =>
		localStorage.setItem("words-ex:fake-batch-size", "2"),
	);

/** ↑ на фразе `index`: перевод и подпись под ней. */
async function revealAt(page: Page, index: number) {
	const [start = 0] = CUES[index] ?? [];
	await setTime(page, start + 1500);
	await page.keyboard.press("ArrowLeft");
	await page.keyboard.press("ArrowUp");
}

test("Claude: сеть пропала посреди перевода — серия переведена до конца, запасные строки с подписью; сеть вернулась — переводятся только они", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await smallBatches(context);
		const sent: string[][] = [];
		const options: FakeCloudOptions = {
			offlineAfter: 1,
			onBatch: (ids) => sent.push(ids),
		};
		await fakeClaudeApi(context, options);
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { page, logs } = await openFakeYoutube(context);
		await expect
			.poll(() => logs.join("\n"), { timeout: 20_000 })
			.toMatch(
				/перевод youtube:e2e:en\.human: из кэша 0, переведено [12], запасной [34],/,
			);
		const byCue = await claudeCues(context);
		expect(Object.keys(byCue)).toHaveLength(5);
		const spare = Object.keys(byCue).filter((k) => byCue[k]?.fallback);
		// Дошла одна пачка (1 или 2 фразы), остальное — Chrome с пометкой «сеть».
		expect(spare.length).toBe(5 - sent.flat().length);
		for (const k of spare) {
			expect(byCue[k]?.fallback).toBe("network");
			expect(byCue[k]?.ru).toMatch(/^ru: /);
		}
		for (const k of sent.flat()) expect(byCue[k]?.ru).toMatch(/^claude: /);

		await revealAt(page, Number(spare[0]));
		await expect(page.getByTestId("fallback-tip")).toContainText(
			"there was no network",
		);
		await expect(ruText(page)).toContainText("ru: ");
		// Подсказка своя: скрыта, видна по наведению на значок.
		const tip = page.getByTestId("fallback-tip");
		await expect(tip).toBeHidden();
		await page.getByTestId("fallback").hover();
		await expect(tip).toBeVisible();
		await page.mouse.move(5, 715);

		const panel = await openEpisodePanel(context, id, "youtube:e2e");
		await expect(panel.getByTestId("episode-translation")).toHaveText(
			`Claude Haiku 5.5: 5 of 5 — done, of them by fallback Chrome: ${spare.length}`,
		);

		// Сеть вернулась: при открытии к API уходят только помеченные строки.
		options.offlineAfter = undefined;
		sent.length = 0;
		logs.length = 0;
		await page.reload();
		await expect
			.poll(() => logs.join("\n"))
			.toContain(
				`перевод youtube:e2e:en.human: из кэша 5, переведено ${spare.length}`,
			);
		expect(sent.flat().sort()).toEqual([...spare].sort());
		expect(logs.join("\n")).toContain(
			`запасных строк ${spare.length} — переводим заново`,
		);
		const again = await claudeCues(context);
		expect(Object.values(again).filter((t) => t.fallback)).toEqual([]);
		await expect(panel.getByTestId("episode-translation")).toHaveText(
			"Claude Haiku 5.5: 5 of 5 — done",
		);
		await revealAt(page, Number(spare[0]));
		await expect(ruText(page)).toHaveText(/^claude: /);
		await expect(page.getByTestId("fallback")).toHaveCount(0);
	});
});

test("Claude: 429 дважды — повтор после паузы, переводит Claude, запасного нет", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context, { rateLimit: 2 });
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { logs } = await openFakeYoutube(context);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2e:en.human: из кэша 0, переведено 5, за");
		expect(api.batch).toBe(3);
		expect(
			Object.values(await claudeCues(context)).map((t) => t.fallback),
		).toEqual([undefined, undefined, undefined, undefined, undefined]);
	});
});

test("Claude: 429 всегда — после повторов Chrome с подписью «лимит»", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context, { rateLimit: Infinity });
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { page, logs } = await openFakeYoutube(context);
		await expect
			.poll(() => logs.join("\n"), { timeout: 20_000 })
			.toContain("из кэша 0, переведено 0, запасной 5");
		// Попытка и 3 повтора.
		expect(api.batch).toBe(4);
		await revealAt(page, 1);
		await expect(ruText(page)).toContainText("ru: Second line.");
		await expect(page.getByTestId("fallback-tip")).toContainText(
			"request limit",
		);
	});
});

test("Claude: отказ модели — Chrome с подписью «отказ модели»; повторное открытие — 0 запросов", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context, { refuse: true });
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { page, logs } = await openFakeYoutube(context);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("из кэша 0, переведено 0, запасной 5");
		// Отказ не повторяем; 5 фраз пополам не делятся.
		expect(api.batch).toBe(1);
		expect((await claudeCues(context))["1"]).toEqual({
			ru: "ru: Second line.",
			idioms: [],
			fallback: "refusal",
		});
		await revealAt(page, 1);
		await expect(page.getByTestId("fallback-tip")).toContainText(
			"refused to translate",
		);

		logs.length = 0;
		await page.reload();
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2e:en.human: из кэша 5, переведено 0");
		expect(api.batch).toBe(1);
	});
});

test("«всегда», размыт: подпись запасного перевода размыта вместе с ним", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await fakeClaudeApi(context, { refuse: true });
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { page, logs } = await openFakeYoutube(context);
		await expect.poll(() => logs.join("\n")).toContain("запасной 5");
		await setPower(page, true, "always");
		await setTime(page, 4500);
		await expect(ruText(page)).toHaveAttribute("data-look", "blur");
		await expect(ruText(page).getByTestId("fallback-tip")).toContainText(
			"refused to translate",
		);
	});
});

// Этап 10b: Gemini через фон; API Gemini подделан в контексте (`fakeGeminiApi`).
const GEMINI_TRANSLATION =
	"youtube:e2e:en.human:gemini:gemini-3.5-flash-lite:1";
const GEMINI_KEY = "AIza-e2e-0000";

test("Gemini: подготовка и перевод с идиомами ложатся в кэш; ↑ показывает его; перезагрузка — 0 запросов к API", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeGeminiApi(context);
		await chooseProvider(context, id, "gemini", GEMINI_KEY);
		const { page, logs } = await openFakeYoutube(context);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2e:en.human: из кэша 0, переведено 5");
		expect(api).toEqual({
			prepare: 1,
			batch: 1,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
		const row = await readDb(context, "translations", GEMINI_TRANSLATION);
		expect(row?.synopsis).toBe("Тестовое видео.");
		expect((row?.byCue as Record<string, unknown> | undefined)?.["1"]).toEqual({
			ru: "gemini: Second line.",
			idioms: [{ tokens: [0, 1], expr: "Second line.", meaning: "идиома" }],
		});
		expect(await translatedLines(page)).toBe(0);
		expect(await translatorStatus(page)).toBe(
			"Translation: Gemini 3.5 Flash-Lite",
		);

		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText("gemini: Second line.");

		logs.length = 0;
		await page.reload();
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2e:en.human: из кэша 5, переведено 0");
		expect(api).toEqual({
			prepare: 1,
			batch: 1,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
	});
});

test("кэш у каждого провайдера свой: Claude → Gemini → снова Claude на открытой вкладке, без новых запросов", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const claude = await fakeClaudeApi(context);
		const gemini = await fakeGeminiApi(context);
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { page, logs } = await openFakeYoutube(context);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("из кэша 0, переведено 5");
		expect(claude).toEqual({
			prepare: 1,
			batch: 1,
			lookup: 0,
			explain: 0,
			chat: 0,
		});

		logs.length = 0;
		await chooseProvider(context, id, "gemini", GEMINI_KEY);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("из кэша 0, переведено 5");
		expect(gemini).toEqual({
			prepare: 1,
			batch: 1,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
		expect(
			await readDb(context, "translations", CLAUDE_TRANSLATION),
		).not.toBeNull();
		expect(
			await readDb(context, "translations", GEMINI_TRANSLATION),
		).not.toBeNull();
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText("gemini: Second line.");

		logs.length = 0;
		await chooseProvider(context, id, "anthropic");
		await expect
			.poll(() => logs.join("\n"))
			.toContain("из кэша 5, переведено 0");
		expect(claude).toEqual({
			prepare: 1,
			batch: 1,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
		expect(gemini).toEqual({
			prepare: 1,
			batch: 1,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText("claude: Second line.");
	});
});

// Этап 12: dev-страница слепого сравнения по кэшам двух провайдеров.
test("сравнение: слепая оценка по кэшам Claude и Gemini — без имён до раскрытия, голоса переживают перезагрузку, итог с отказами и ценой", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await smallBatches(context);
		// Пачки по 2: [0, 1], [2, 3], [4] — Claude отказывается только на последней.
		await fakeClaudeApi(context, { refuseIds: ["4"] });
		await fakeGeminiApi(context);
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { logs } = await openFakeYoutube(context);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("из кэша 0, переведено 4, запасной 1");
		logs.length = 0;
		await chooseProvider(context, id, "gemini", GEMINI_KEY, { free: true });
		await expect
			.poll(() => logs.join("\n"))
			.toContain("из кэша 0, переведено 5");

		const page = await context.newPage();
		await page.goto(`chrome-extension://${id}/compare.html`);
		await expect(page.getByTestId("compare-track")).toHaveCount(1);
		// Фраза с отказом Claude ушла в запасной Chrome — в пары не идёт.
		await expect(page.getByTestId("compare-track")).toContainText(
			"пар 4, исключено (запасной или без перевода) 1",
		);
		await page.getByTestId("compare-start").click();

		// Имени провайдера нет в DOM страницы до раскрытия. Переводы подделок подписаны «claude:» и
		// «gemini:» — их текст из проверки убираем, атрибуты остаются. `<head>` не смотрим: там имена
		// файлов сборки (`gemini-….js`), их Vite выбирает сам.
		const blind = () =>
			page.evaluate(() => {
				const doc = document.body.cloneNode(true) as HTMLElement;
				for (const el of doc.querySelectorAll(
					"[data-testid=compare-left], [data-testid=compare-right]",
				))
					for (const node of [...el.childNodes])
						if (node.nodeType === Node.TEXT_NODE) node.remove();
				return doc.outerHTML;
			});
		const leak = /claude|gemini|anthropic|haiku|flash/i;
		expect(await blind()).not.toMatch(leak);

		// Голос «А лучше» на каждую пару; Claude выигрывает там, где он слева.
		let claudeLeft = 0;
		const voteLeft = async (n: number) => {
			await expect(page.getByTestId("compare-progress")).toContainText(
				`${n} из 4`,
			);
			expect(await blind()).not.toMatch(leak);
			const left = await page.getByTestId("compare-left").textContent();
			if (left?.includes("claude:")) claudeLeft++;
			await page.keyboard.press("1");
		};
		await voteLeft(1);
		await voteLeft(2);
		await page.reload();
		await expect(page.getByTestId("compare-progress")).toContainText(
			"3 из 4 · голосов 2",
		);
		await voteLeft(3);
		await voteLeft(4);
		await expect(page.getByTestId("compare-progress")).toContainText(
			"Все 4 пар оценены",
		);
		expect(await blind()).not.toMatch(leak);

		await page.getByTestId("compare-reveal").click();
		await expect(page.getByTestId("compare-total")).toHaveText(
			`Claude Haiku 5.5 — ${claudeLeft}, Gemini 3.5 Flash-Lite — ${4 - claudeLeft}, одинаково — 0, оба плохо — 0`,
		);
		const summary = await page.getByTestId("compare-summary").inputValue();
		expect(summary).toContain("Claude Haiku 5.5: отказ 1, невалидно 0");
		expect(summary).toContain("без перевода 0 из 5 (20.0%)");
		expect(summary).toContain("Gemini 3.5 Flash-Lite: отказ 0");
		// Бесплатный Gemini пишет цену 0 — на странице она по платной цене 3.5.
		const gemini = summary
			.split("\n")
			.find((l) => l.includes("Gemini 3.5 Flash-Lite: "));
		expect(gemini).toMatch(/× 60 — \$\d+\.\d{3}/);
		expect(gemini).not.toContain("$0.000 за серию");

		// Раскрытие переживает перезагрузку.
		await page.reload();
		await expect(page.getByTestId("compare-report")).toBeVisible();
	});
});

// Этап 13b: dev-страница покрытия словаря по кэшированным дорожкам.
test("покрытие словаря: дорожка двойника из кэша, слова найдены в словаре фона", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await openFakeYoutube(context);
		await expect
			.poll(() => readDb(context, "meta", "dictionary"), { timeout: 30_000 })
			.toBeTruthy();
		await expect
			.poll(() => readDb(context, "tracks", "youtube:e2e:en.human"))
			.toBeTruthy();

		const page = await context.newPage();
		await page.goto(`chrome-extension://${id}/dictionary-coverage.html`);
		// «First line.» … «Fifth line.»: 10 слов, 6 разных, все в словаре.
		await expect(page.getByTestId("coverage-track")).toHaveCount(1);
		await expect(page.getByTestId("coverage-track")).toContainText(
			"слов 10, найдено 100.0%; разных 6, найдено 100.0%",
		);
		await expect(page.getByTestId("coverage-summary")).toHaveValue(
			/\| \*\*Итого\*\* \| 10 \| 100\.0% \| 6 \| 100\.0% \|/,
		);
	});
});

test("Gemini без ключа — «нужен ключ Gemini», запросов нет, хотя ключ Anthropic есть", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeGeminiApi(context);
		// С ключом Anthropic, но без ключа Gemini.
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		await chooseProvider(context, id, "gemini");
		const { page } = await openFakeYoutube(context);
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText(
			"Translation: Gemini key needed in Settings",
		);
		expect(await translatorStatus(page)).toBe(
			"Translation: Gemini key needed in Settings",
		);
		expect(api).toEqual({
			prepare: 0,
			batch: 0,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
		expect(await translatedLines(page)).toBe(0);
	});
});

test("Gemini: ключ отвергнут (401) — в меню «ключ Gemini не подошёл», остальные пачки не шлём", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeGeminiApi(context, { status: 401 });
		await chooseProvider(context, id, "gemini", GEMINI_KEY);
		const { page } = await openFakeYoutube(context);
		await expect
			.poll(() => translatorStatus(page))
			.toBe("Translation: the Gemini key didn’t work");
		expect(api.batch).toBe(1);
	});
});

test("Gemini платный, «спрашивать», модель 2.5: вопрос с его именем, до ответа 0 запросов; «да» — кэш под этой моделью", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeGeminiApi(context);
		await chooseProvider(context, id, "gemini", GEMINI_KEY, {
			ask: true,
			model: "gemini-2.5-flash-lite",
		});
		const { page, logs } = await openFakeYoutube(context);
		const ask = page.locator("#words-ex-controls").getByTestId("confirm");
		await expect(ask).toContainText(
			"Translate the episode with Gemini 2.5 Flash-Lite? ≈ 1K tokens, < $0.01",
		);
		await page.waitForTimeout(500);
		expect(api).toEqual({
			prepare: 0,
			batch: 0,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
		await page.locator("#words-ex-controls").getByTestId("confirm-yes").click();
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2e:en.human: из кэша 0, переведено 5");
		expect(
			await readDb(
				context,
				"translations",
				"youtube:e2e:en.human:gemini:gemini-2.5-flash-lite:1",
			),
		).not.toBeNull();
	});
});

test("Gemini, бесплатный тариф: без вопроса даже с «спрашивать»; usage с ценой 0; панель «Серия»", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeGeminiApi(context);
		await chooseProvider(context, id, "gemini", GEMINI_KEY, {
			ask: true,
			free: true,
		});
		const { page, logs } = await openFakeYoutube(context);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2e:en.human: из кэша 0, переведено 5");
		await expect(
			page.locator("#words-ex-controls").getByTestId("confirm"),
		).toHaveCount(0);
		await expect
			.poll(async () => (await readUsage(context, "youtube:e2e")).length)
			.toBe(api.prepare + api.batch);
		const rows = await readUsage(context, "youtube:e2e");
		for (const row of rows)
			expect(row).toMatchObject({
				provider: "gemini",
				model: "gemini-3.5-flash-lite",
				// Мысли модели — в выходе: 40 + 10.
				tokensIn: 100,
				tokensOut: 50,
				costUsd: 0,
			});

		const panel = await openEpisodePanel(context, id, "youtube:e2e");
		await expect(panel.getByTestId("episode-translation")).toHaveText(
			"Gemini 3.5 Flash-Lite (free): 5 of 5 — done",
		);
		await expect(panel.getByTestId("episode-cost")).toHaveText(
			"2 requests: in 200, out 100 tokens, ≈ $0.0000",
		);
	});
});

test("Gemini: сеть пропала посреди перевода — запасные строки с подсказкой про Gemini", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await smallBatches(context);
		const sent: string[][] = [];
		await fakeGeminiApi(context, {
			offlineAfter: 1,
			onBatch: (ids) => sent.push(ids),
		});
		await chooseProvider(context, id, "gemini", GEMINI_KEY);
		const { page, logs } = await openFakeYoutube(context);
		await expect
			.poll(() => logs.join("\n"), { timeout: 20_000 })
			.toMatch(/из кэша 0, переведено [12], запасной [34],/);
		const byCue = ((await readDb(context, "translations", GEMINI_TRANSLATION))
			?.byCue ?? {}) as Record<string, CueRow>;
		const spare = Object.keys(byCue).filter((k) => byCue[k]?.fallback);
		expect(spare.length).toBe(5 - sent.flat().length);
		await revealAt(page, Number(spare[0]));
		await expect(page.getByTestId("fallback-tip")).toContainText(
			"there was no network. Gemini will translate it again next time you open the episode",
		);
	});
});

// Этап 11a: видео только с автосубтитрами — эвристическая нарезка потока слов по паузам.
// Фраза k: 5 слов с 1000 + 3000k мс через 300 мс, конец — через 1 с после последнего слова.
const ASR = { id: "e2asr", ready: "4 фраз для e2asr (youtube:e2asr:en.asr)" };

// Этап 27i-a: Custom API — сервер с протоколом OpenAI (`fakeCustomApi`).
const CUSTOM_TRANSLATION =
	"youtube:e2e:en.human:custom:test-model@llm.example.test/v1:1";
const NO_CALLS = { prepare: 0, batch: 0, lookup: 0, explain: 0, chat: 0 };

test("Custom API: подготовка и перевод ложатся в кэш; ↑ показывает его; перезагрузка — 0 запросов к API", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeCustomApi(context);
		await chooseProvider(context, id, "custom", "sk-test");
		const { page, logs } = await openFakeYoutube(context);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2e:en.human: из кэша 0, переведено 5");
		expect(api).toEqual({ ...NO_CALLS, prepare: 1, batch: 1 });
		const row = await readDb(context, "translations", CUSTOM_TRANSLATION);
		expect(row).toMatchObject({ provider: "custom", model: "test-model" });
		expect(row?.synopsis).toBe("Тестовое видео.");
		expect(await translatedLines(page)).toBe(0);
		expect(await translatorStatus(page)).toBe("Translation: test-model");

		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText("custom: Second line.");

		logs.length = 0;
		await page.reload();
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2e:en.human: из кэша 5, переведено 0");
		expect(api).toEqual({ ...NO_CALLS, prepare: 1, batch: 1 });
	});
});

test("Custom API: сервер не знает response_format — JSON в тексте, серия переведена", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeCustomApi(context, { rejectSchema: true });
		await chooseProvider(context, id, "custom", "sk-test");
		const { page, logs } = await openFakeYoutube(context);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2e:en.human: из кэша 0, переведено 5");
		expect(
			api.systems.some((s) => s.includes("matching this JSON Schema")),
		).toBe(true);
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText("custom: Second line.");
	});
});

test("кэш у каждого провайдера свой: Gemini → Custom API → снова Gemini, без новых запросов", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const gemini = await fakeGeminiApi(context);
		const custom = await fakeCustomApi(context);
		await chooseProvider(context, id, "gemini", GEMINI_KEY);
		const { page, logs } = await openFakeYoutube(context);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("из кэша 0, переведено 5");

		logs.length = 0;
		await chooseProvider(context, id, "custom", "sk-test");
		await expect
			.poll(() => logs.join("\n"))
			.toContain("из кэша 0, переведено 5");
		expect(custom).toEqual({ ...NO_CALLS, prepare: 1, batch: 1 });
		expect(
			await readDb(context, "translations", GEMINI_TRANSLATION),
		).not.toBeNull();
		expect(
			await readDb(context, "translations", CUSTOM_TRANSLATION),
		).not.toBeNull();
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText("custom: Second line.");

		logs.length = 0;
		await chooseProvider(context, id, "gemini");
		await expect
			.poll(() => logs.join("\n"))
			.toContain("из кэша 5, переведено 0");
		expect(gemini).toEqual({ ...NO_CALLS, prepare: 1, batch: 1 });
		expect(custom).toEqual({ ...NO_CALLS, prepare: 1, batch: 1 });
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText("gemini: Second line.");
	});
});

test("Custom API, «спрашивать»: вопрос без цены в $ — только токены; «да» — перевод; usage с ценой 0", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeCustomApi(context);
		await chooseProvider(context, id, "custom", "sk-test", { ask: true });
		const { page, logs } = await openFakeYoutube(context);
		const ask = page.locator("#words-ex-controls").getByTestId("confirm");
		await expect(ask).toBeVisible();
		const question = await translatorStatus(page);
		expect(question).toBe("Translate the episode with test-model? ≈ 1K tokens");
		expect(question).not.toContain("$");
		expect(api).toEqual(NO_CALLS);
		await ask.getByTestId("confirm-yes").click();
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2e:en.human: из кэша 0, переведено 5");
		await expect
			.poll(async () => (await readUsage(context, "youtube:e2e")).length)
			.toBe(api.prepare + api.batch);
		for (const row of await readUsage(context, "youtube:e2e"))
			expect(row).toMatchObject({
				provider: "custom",
				model: "test-model",
				tokensIn: 100,
				tokensOut: 50,
				costUsd: 0,
			});
	});
});

test("Custom API без модели — «настройте Custom API», запросов нет", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeCustomApi(context);
		await chooseProvider(context, id, "custom", "sk-test", { model: "" });
		const { page } = await openFakeYoutube(context);
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText(
			"Translation: set up Custom API in Settings",
		);
		expect(await translatorStatus(page)).toBe(
			"Translation: set up Custom API in Settings",
		);
		expect(api).toEqual(NO_CALLS);
		expect(await translatedLines(page)).toBe(0);
	});
});

test("автосубтитры: фразы по паузам, ←/→ по ним; поток слов в БД; перезагрузка — из кэша", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const json3: string[] = [];
		context.on("request", (r) => {
			if (r.url().includes("fmt=json3")) json3.push(r.url());
		});
		const { page, logs } = await openFakeYoutube(context, true, ASR);
		expect(json3).toHaveLength(1);
		expect(new URL(json3[0] ?? "").searchParams.get("kind")).toBe("asr");

		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("and then nobody came back");
		await expect.poll(async () => (await state(page)).paused).toBe(true);
		let { ms } = await state(page);
		expect(ms).toBeGreaterThanOrEqual(4000);
		expect(ms).toBeLessThanOrEqual(6200 + 150);

		await page.keyboard.press("ArrowRight");
		await expect(cueText(page)).toHaveText("we waited for an hour");
		await expect.poll(async () => (await state(page)).ms).toBeGreaterThan(7000);
		await expect.poll(async () => (await state(page)).paused).toBe(true);
		({ ms } = await state(page));
		expect(ms).toBeLessThanOrEqual(9200 + 150);

		await expect
			.poll(async () => {
				const track = await readDb(context, "tracks", "youtube:e2asr:en.asr");
				return [
					(track?.cues as { id: string }[] | undefined)?.map((c) => c.id),
					(track?.words as unknown[] | undefined)?.length,
					track?.kind,
				];
			})
			.toEqual([["0-4", "5-9", "10-14", "15-19"], 20, "asr"]);

		logs.length = 0;
		await page.reload();
		await expect.poll(() => logs.join("\n")).toContain(ASR.ready);
		expect(json3).toHaveLength(1);
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.play());
		await page.mouse.click(5, 715);
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("and then nobody came back");
	});
});

// Этап 11c: подсветка произносимых слов. Слова фразы «and then nobody came back» —
// в 4000, 4300, 4600, 4900, 5200 мс; ещё не сказанное помечено `data-ahead`.
const ahead = (page: Page) =>
	page.locator("#words-ex-overlay .w[data-ahead]").count();

// Сколько слов приглушено после каждой смены подсветки: пишет сама страница, без опроса.
const recordAhead = (page: Page) =>
	page.evaluate(() => {
		const root = document.querySelector("#words-ex-overlay")?.shadowRoot;
		const log: number[] = [];
		const changes: string[] = [];
		(window as unknown as { __ahead: number[] }).__ahead = log;
		(window as unknown as { __changes: string[] }).__changes = changes;
		if (!root) return;
		new MutationObserver((records) => {
			for (const r of records)
				changes.push(r.type === "attributes" ? `${r.attributeName}` : r.type);
			const n = root.querySelectorAll(".w[data-ahead]").length;
			if (log.at(-1) !== n) log.push(n);
		}).observe(root, { subtree: true, childList: true, attributes: true });
	});
const recorded = (page: Page) =>
	page.evaluate(() => {
		const w = window as unknown as { __ahead: number[]; __changes: string[] };
		return { ahead: w.__ahead, changes: w.__changes };
	});

test("автосубтитры, «всегда»: горят ровно сказанные слова, перемотка назад гасит лишние", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context, false, ASR);
		await setPower(page, true, "always");
		await expect.poll(() => logs.join("\n")).toContain(ASR.ready);
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());

		// Между вторым и третьим словом, на паузе: кадры не идут, подсветку ставит перемотка.
		await setTime(page, 4450);
		await expect(cueText(page)).toHaveText("and then nobody came back");
		await expect(page.locator("#words-ex-overlay .w")).toHaveCount(5);
		await expect.poll(() => ahead(page)).toBe(3);

		await recordAhead(page);
		await setTime(page, 5000);
		await expect.poll(() => ahead(page)).toBe(1);
		await setTime(page, 4100);
		await expect.poll(() => ahead(page)).toBe(4);
		// Меняется только пометка слов: плашку и строки не перестраивали.
		const { changes } = await recorded(page);
		expect(new Set(changes)).toEqual(new Set(["data-ahead"]));

		// Играет — слова загораются по ходу, в конце фразы горят все.
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.play());
		await expect.poll(() => ahead(page)).toBe(0);
	});
});

test("автосубтитры, «на слух»: ← и ↓ начинают подсветку заново, на паузе в конце горит вся фраза", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true, ASR);
		await setTime(page, 8000);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("we waited for an hour");
		await expect.poll(async () => (await state(page)).paused).toBe(true);
		expect(await ahead(page)).toBe(0);

		// ↓ — повтор: подсветка с начала, без вспышки всей фразы от старого времени.
		await recordAhead(page);
		await page.keyboard.press("ArrowDown");
		await expect.poll(async () => (await state(page)).paused).toBe(false);
		await expect.poll(async () => (await state(page)).paused).toBe(true);
		expect(await ahead(page)).toBe(0);
		let { ahead: log } = await recorded(page);
		expect(log[0]).toBeGreaterThanOrEqual(4);
		expect(log).toEqual([...log].sort((a, b) => b - a));
		expect(log.at(-1)).toBe(0);

		// ← на паузе — фраза раньше, её подсветка тоже с начала.
		await recordAhead(page);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("and then nobody came back");
		await expect.poll(async () => (await state(page)).paused).toBe(false);
		await expect.poll(async () => (await state(page)).paused).toBe(true);
		({ ahead: log } = await recorded(page));
		expect(log[0]).toBeGreaterThanOrEqual(4);
		expect(log).toEqual([...log].sort((a, b) => b - a));
		expect(log.at(-1)).toBe(0);
	});
});

// Этап 11b: нарезка LLM. Подделка API режет поток e2asr на фразы по 10 слов:
// «So we went down there and then nobody came back.» [1000, 6200] и
// «We waited for an hour then we went home again.» [7000, 12200].
const ASR_TRANSLATION = "youtube:e2asr:en.asr:anthropic:claude-haiku-5-5:3";

test("автосубтитры, Claude: фразы LLM с пунктуацией, ← по ним, ↑ — перевод; перезагрузка — 0 запросов", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context);
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { page, logs } = await openFakeYoutube(context, true, ASR);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2asr:en.asr: из кэша 0, переведено 2");
		expect(api).toEqual({
			prepare: 1,
			batch: 1,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
		const row = await readDb(context, "translations", ASR_TRANSLATION);
		expect(Object.keys(row?.byCue as object).sort()).toEqual(["0-9", "10-19"]);

		// 5500 — во второй эвристической фразе, но в первой фразе LLM: ← идёт к её началу.
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText(
			"So we went down there and then nobody came back.",
		);
		// Фраза LLM длиннее 5 с.
		await expect
			.poll(async () => (await state(page)).paused, { timeout: 10_000 })
			.toBe(true);
		const seeks = await page.evaluate(
			() => (window as unknown as { __seeks: number[] }).__seeks,
		);
		expect(Math.abs((seeks.at(-1) ?? 0) - 1000)).toBeLessThanOrEqual(150);
		expect((await state(page)).ms).toBeLessThanOrEqual(6200 + 150);
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText(
			"claude: So we went down there and then nobody came back.",
		);
		await page.keyboard.press("ArrowRight");
		await expect(cueText(page)).toHaveText(
			"We waited for an hour then we went home again.",
		);

		logs.length = 0;
		await page.reload();
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2asr:en.asr: из кэша 2, переведено 0");
		expect(api).toEqual({
			prepare: 1,
			batch: 1,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.play());
		await page.mouse.click(5, 715);
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText(
			"So we went down there and then nobody came back.",
		);
	});
});

test("автосубтитры, Claude: фразы модели не легли на слова — эвристика остаётся, строки запасного перевода", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await fakeClaudeApi(context, { misalign: true });
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { page, logs } = await openFakeYoutube(context, true, ASR);
		await expect
			.poll(() => logs.join("\n"))
			.toContain(
				"перевод youtube:e2asr:en.asr: из кэша 0, переведено 0, запасной 4",
			);
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("and then nobody came back");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toContainText("and then nobody came back");
	});
});

// Попап слова (этап 14a): первая фраза двойника `e2w` — «Tyler ran away.»: форма, слово-лемма и имя.
const WORDS_VIDEO = { id: "e2w", ready: "5 фраз для e2w" };
const word = (page: Page, text: string) =>
	page
		.locator("#words-ex-overlay .w")
		.filter({ hasText: new RegExp(`^${text}$`) });
const popup = (page: Page) => page.getByTestId("word-popup");
// Первое наведение может попасть на первую загрузку словаря в IndexedDB — секунды.
const DICT_LOAD = { timeout: 20_000 };

// «На слух»: ← на первую фразу, пауза в её конце.
async function peekFirst(page: Page) {
	await setTime(page, 2500);
	await page.keyboard.press("ArrowLeft");
	await expect(cueText(page)).toHaveText("Tyler ran away.");
	await expectPausedAtEnd(page, 0);
}

test("попап в «на слух»: 1–3 перевода, без слова, транскрипции и озвучки; уход мыши видео не запускает", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true, WORDS_VIDEO);
		await peekFirst(page);
		await word(page, "ran").hover();
		await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
		// Только перевод: слово видно в строке, транскрипции и озвучки нет.
		const lines = await popup(page).locator(".ru-word").allTextContents();
		expect(lines.length).toBeGreaterThanOrEqual(1);
		expect(lines.length).toBeLessThanOrEqual(3);
		expect(lines[0]).toBe("бегать");
		await expect(popup(page)).not.toContainText("ran");
		await expect(popup(page)).not.toContainText("/");
		await expect(page.getByTestId("word-speak")).toHaveCount(0);

		// Уход с попапа: попап закрыт, видео стоит, фраза видна.
		await popup(page).hover();
		await page.mouse.move(5, 5);
		await expect(popup(page)).toHaveCount(0);
		await page.waitForTimeout(1000);
		expect((await state(page)).paused).toBe(true);
		await expect(cueText(page)).toHaveText("Tyler ran away.");
	});
});

// Попап не убегает из-под мыши (27j): по пути к нему мышь задевает соседние слова (на второй
// строке — слова первой). Целится в попап — переключение ждёт; ведут по словам — сразу.
test("попап: путь к попапу через соседнее слово его не переключает, ведение по словам — сразу", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true, WORDS_VIDEO);
		await peekFirst(page);
		const box = async (el: ReturnType<typeof popup>) => {
			const r = await el.boundingBox();
			if (!r) throw new Error("нет рамки");
			return r;
		};
		const ran = await box(word(page, "ran"));
		// Мышь у нижнего левого края «ran»: попап над ним.
		await page.mouse.move(ran.x + 3, ran.y + ran.height - 3);
		await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
		await expect(popup(page).locator(".ru-word").first()).toHaveText("бегать");
		const tyler = await box(word(page, "Tyler"));
		const pop = await box(popup(page));
		// Наискосок вверх через угол «Tyler» — и в попап: он тот же.
		await page.mouse.move(tyler.x + tyler.width - 3, tyler.y + 3);
		await page.mouse.move(pop.x + pop.width / 2, pop.y + pop.height / 2, {
			steps: 3,
		});
		await page.waitForTimeout(500);
		await expect(popup(page).locator(".ru-word").first()).toHaveText("бегать");
		// Вбок по строке — попап у нового слова сразу, без задержки.
		await page.mouse.move(ran.x + ran.width / 2, ran.y + ran.height / 2);
		await expect(popup(page).locator(".ru-word").first()).toHaveText("бегать");
		const away = await box(word(page, "away"));
		await page.mouse.move(away.x + away.width / 2, away.y + away.height / 2);
		await expect(popup(page).locator(".ru-word").first()).toHaveText("прочь", {
			timeout: 150,
		});
		// Попап выше слов: приглушённые слова не перекрывают его.
		expect(
			await popup(page).evaluate((el) => Number(getComputedStyle(el).zIndex)),
		).toBeGreaterThan(0);
	});
});

test("попап в «всегда»: наведение открывает, уход закрывает", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		// Выключено → кнопка сразу «всегда»: без шага «выкл», дорожка грузится один раз.
		const { page, logs } = await openFakeYoutube(context, false, WORDS_VIDEO);
		await setPower(page, true, "always");
		await expect.poll(() => logs.join("\n")).toContain(WORDS_VIDEO.ready);
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
		await setTime(page, 1500);
		await expect(cueText(page)).toHaveText("Tyler ran away.");
		// Перевод под строкой поднимает плашку: наводим, когда он уже на месте.
		await expect(ruText(page)).toBeVisible();
		await word(page, "away").hover();
		await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
		await expect(popup(page).locator(".ru-word").first()).toHaveText("прочь");
		await expect(popup(page)).not.toContainText("away");
		await page.mouse.move(5, 5);
		await expect(popup(page)).toHaveCount(0);
	});
});

test("попап открывается ≤ 100 мс: статьи реплики уже в памяти", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true, WORDS_VIDEO);
		await peekFirst(page);
		// Первая загрузка словаря в IndexedDB — секунды: ждём, пока попап заработает.
		await word(page, "Tyler").hover();
		await expect(popup(page)).toHaveAttribute(
			"data-state",
			"unknown",
			DICT_LOAD,
		);
		await page.mouse.move(5, 5);
		await expect(popup(page)).toHaveCount(0);

		const times: number[] = [];
		for (const text of ["ran", "away", "ran"])
			times.push(
				await page.evaluate(async (text) => {
					const root = document.getElementById("words-ex-overlay")?.shadowRoot;
					const span = [
						...(root?.querySelectorAll<HTMLElement>(".w") ?? []),
					].find((el) => el.textContent === text);
					if (!root || !span) throw new Error(`нет слова ${text}`);
					const open = () =>
						root.querySelector(
							`[data-testid="word-popup"][data-word="${text}"]:not([data-state="loading"])`,
						);
					const start = performance.now();
					span.dispatchEvent(new PointerEvent("pointerenter"));
					await new Promise<void>((done) => {
						if (open()) return done();
						const watch = new MutationObserver(() => {
							if (!open()) return;
							watch.disconnect();
							done();
						});
						watch.observe(root, {
							subtree: true,
							childList: true,
							characterData: true,
							attributes: true,
						});
					});
					const ms = performance.now() - start;
					span.dispatchEvent(new PointerEvent("pointerleave"));
					await new Promise((r) => setTimeout(r, 300));
					return ms;
				}, text),
			);
		console.info(
			`[e2e] попап: ${times.map((t) => t.toFixed(1)).join(", ")} мс`,
		);
		for (const ms of times) expect(ms).toBeLessThanOrEqual(100);
	});
});

test("попап — над самим словом второй строки, своим цветом; артикль — пометка", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true, WORDS_VIDEO);
		// Вторая фраза `e2w` — диалог в две строки: «Second line.» / «Is a test.».
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expectPausedAtEnd(page, 1);
		const target = word(page, "a");
		await target.hover();
		await expect(popup(page)).toHaveAttribute("data-state", "note", DICT_LOAD);
		await expect(popup(page).locator(".ru-word")).toHaveText("артикль");

		// Все рамки — в один момент, в странице: плашка растёт снизу вверх, если что-то появится.
		const box = await page.evaluate(() => {
			const root = document.getElementById("words-ex-overlay")?.shadowRoot;
			const rect = (el?: Element | null) => {
				if (!el) throw new Error("нет элемента");
				const { top, bottom, left, width } = el.getBoundingClientRect();
				return { top, bottom, center: left + width / 2 };
			};
			const words = [...(root?.querySelectorAll(".w") ?? [])];
			return {
				pop: rect(root?.querySelector(".pop")),
				cue: rect(root?.querySelector(".cue")),
				first: rect(words.find((el) => el.textContent === "Second")),
				word: rect(words.find((el) => el.textContent === "a")),
			};
		});
		// «a» — на второй строке; низ попапа — чуть выше него, ниже первой строки: над словом, а не над плашкой.
		expect(box.word.top).toBeGreaterThan(box.first.bottom - 1);
		expect(box.pop.bottom).toBeLessThanOrEqual(box.word.top);
		expect(box.pop.bottom).toBeGreaterThan(box.word.top - 20);
		expect(box.pop.bottom).toBeGreaterThan(box.cue.top);
		expect(Math.abs(box.pop.center - box.word.center)).toBeLessThan(2);
		expect(
			await popup(page).evaluate((el) => getComputedStyle(el).backgroundColor),
		).toBe("rgb(37, 99, 235)");

		// Служебное слово — свой перевод, а не словарный.
		await page.mouse.move(5, 5);
		await word(page, "Is").hover();
		await expect(popup(page).locator(".ru-word").first()).toHaveText("быть");
	});
});

test("слово без статьи: строка переводчика без ключа", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true, WORDS_VIDEO);
		await peekFirst(page);
		await word(page, "Tyler").hover();
		await expect(popup(page)).toHaveAttribute(
			"data-state",
			"unknown",
			DICT_LOAD,
		);
		await expect(popup(page).locator(".ru-word")).toHaveText("ru: Tyler");
	});
});

// Объяснение реплики (этап 15): клик по слову, поддельное облако отвечает потоком.
const explanation = (page: Page) => page.getByTestId("explanation");
const usageKinds = async (context: BrowserContext) =>
	(await readUsage(context, "youtube:e2w")).map((row) => row.kind);
const explained = (clicked: string) =>
	`Объяснение (${clicked}): Tyler ran away.`;

// Перезагрузка на той же вкладке: дорожка заново, видео играет без звука, фокус — странице.
async function reloadWords(page: Page, logs: string[]) {
	logs.length = 0;
	await page.reload();
	await expect.poll(() => logs.join("\n")).toContain(WORDS_VIDEO.ready);
	await page.locator("video").evaluate((v: HTMLVideoElement) => {
		v.muted = true;
		return v.play();
	});
	await page.mouse.click(5, 715);
	await peekFirst(page);
}

async function openWordsWithClaude(
	context: BrowserContext,
	id: string,
	options: Parameters<typeof fakeClaudeApi>[1] = {},
) {
	const api = await fakeClaudeApi(context, options);
	await chooseProvider(context, id, "anthropic", TEST_KEY);
	const { page, logs } = await openFakeYoutube(context, true, WORDS_VIDEO);
	await peekFirst(page);
	// Словарь в IndexedDB при первом запуске — секунды: ждём попап до проверок.
	await word(page, "away").hover();
	await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
	await page.mouse.move(5, 5);
	await expect(popup(page)).toHaveCount(0);
	return { api, page, logs };
}

test("наведение — только словарь: провести по строке и задержаться на слове — ни одного запроса", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { api, page } = await openWordsWithClaude(context, id);
		for (const text of ["Tyler", "ran", "away", "ran", "Tyler"]) {
			const box = await word(page, text).boundingBox();
			if (!box) throw new Error(`нет слова ${text}`);
			await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
				steps: 3,
			});
			await page.waitForTimeout(150);
		}
		await word(page, "ran").hover();
		await page.waitForTimeout(1000);
		await expect(popup(page).locator(".ru-word").first()).toHaveText("бегать");
		await expect(explanation(page)).toHaveCount(0);
		await page.mouse.move(5, 5);
		await expect(popup(page)).toHaveCount(0);
		expect(api).toMatchObject({ lookup: 0, explain: 0 });
	});
});

test("27c–d: компаньон, клик по слову ещё раз сворачивает объяснение; клик по ответу — мини-чат", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { api, page } = await openWordsWithClaude(context, id, {
			sceneDelayMs: 600,
		});
		await word(page, "away").click();
		// Пока ответа нет, компаньон думает, а текста нет.
		await expect(page.getByTestId("companion")).toHaveAttribute(
			"data-mood",
			"thinking",
		);
		await expect(page.getByTestId("explanation-text")).toHaveCount(0);
		await expect(page.getByTestId("thinking")).toBeVisible();
		await expect(page.getByTestId("explanation-text")).toHaveText(
			explained("away"),
			{ timeout: 4000 },
		);
		await expect(page.getByTestId("thinking")).toHaveCount(0);
		await expect(page.getByTestId("companion")).toHaveAttribute(
			"data-mood",
			"talking",
		);

		// Второй клик по тому же слову — остаётся только перевод.
		await word(page, "away").click();
		await expect(explanation(page)).toHaveCount(0);
		await expect(popup(page).locator(".ru-word").first()).toHaveText("прочь");
		await word(page, "away").click();
		await expect(page.getByTestId("explanation-text")).toHaveText(
			explained("away"),
		);
		expect(api.explain).toBe(1);

		// Клик по ответу — поле вопроса с фокусом; буквы в нём до сайта не доходят.
		await page.getByTestId("explanation-text").click();
		const input = page.getByTestId("chat-input");
		await expect(input).toBeFocused();
		await page.keyboard.type("Why away?");
		expect(await siteKeys(page)).not.toContain("W");
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("chat-question")).toHaveText("Why away?");
		await expect(page.getByTestId("chat-answer")).toHaveText(
			"Ответ: Why away?",
			{ timeout: 4000 },
		);
		expect(api.chat).toBe(1);
		await expect(input).toHaveValue("");

		// Чат закрепляет попап: мышь ушла — он на месте, видео стоит.
		await page.mouse.move(5, 5, { steps: 3 });
		await page.waitForTimeout(400);
		await expect(popup(page)).toBeVisible();
		expect((await state(page)).paused).toBe(true);
		await input.press("Escape");
		await expect(input).toHaveCount(0);

		// Поле открывает клик по любому ответу компаньона, не только по первому.
		await page.getByTestId("chat-answer").click();
		await expect(input).toBeFocused();
		await page.keyboard.type("And off?");
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("chat-answer").nth(1)).toHaveText(
			"Ответ: And off?",
			{ timeout: 4000 },
		);
		expect(api.chat).toBe(2);
		await input.press("Escape");
		expect(await usageKinds(context)).toContain("chat");
	});
});

/**
 * Объяснение из памяти: готово сразу, раньше любого ответа сети (`sceneDelayMs`). Срок — у
 * готовности, а не у текста: он набирается по кадрам (`useSmoothText`) и на занятой машине
 * в 300 мс не укладывался.
 */
async function expectExplainedFromMemory(page: Page, text: string) {
	await expect(explanation(page)).toHaveAttribute("data-state", "ready", {
		timeout: 300,
	});
	await expect(explanation(page)).toHaveText(explained(text));
}

test("клик по слову — объяснение потоком с упором на это слово; повторный клик и перезагрузка — из кэша; видео стоит", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { api, page, logs } = await openWordsWithClaude(context, id, {
			sceneDelayMs: 800,
		});
		await word(page, "away").click();
		await expect(explanation(page)).toHaveAttribute("data-state", "streaming");
		await expect(explanation(page)).toHaveAttribute("data-state", "ready", {
			timeout: 4000,
		});
		await expect(explanation(page)).toHaveText(explained("away"));
		// Markdown модели: английское — жирным, звёздочек не видно.
		await expect(explanation(page).locator("b")).toHaveText("Tyler ran away.");
		// Под словарными переводами, а не вместо них.
		await expect(popup(page).locator(".ru-word").first()).toHaveText("прочь");
		expect(api).toMatchObject({ lookup: 0, explain: 1 });
		// Клик по субтитрам до плеера не дошёл.
		expect((await state(page)).paused).toBe(true);

		// Другое слово той же реплики: наведение — без объяснения, клик — своё объяснение.
		await word(page, "Tyler").hover();
		await expect(explanation(page)).toHaveCount(0);
		await word(page, "Tyler").click();
		await expect(explanation(page)).toHaveText(explained("Tyler"), {
			timeout: 4000,
		});
		expect(api.explain).toBe(2);
		// Первое слово снова — из памяти вкладки.
		await word(page, "away").hover();
		await word(page, "away").click();
		await expectExplainedFromMemory(page, "away");
		expect(api.explain).toBe(2);

		await reloadWords(page, logs);
		await word(page, "away").click();
		await expect(explanation(page)).toHaveText(explained("away"), DICT_LOAD);
		expect(api.explain).toBe(2);
		expect(
			(await usageKinds(context)).filter((k) => k === "explain"),
		).toHaveLength(2);
	});
});

test("объяснение не отменяется уходом мыши: оплачено — ложится в кэш", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { api, page } = await openWordsWithClaude(context, id, {
			sceneDelayMs: 1000,
		});
		await word(page, "ran").click();
		await expect.poll(() => api.explain).toBe(1);
		await page.mouse.move(5, 5);
		await expect(popup(page)).toHaveCount(0);
		await expect.poll(() => usageKinds(context)).toContain("explain");
		await word(page, "ran").click();
		await expectExplainedFromMemory(page, "ran");
		expect(api.explain).toBe(1);
	});
});

test("без ключа (Chrome): клик — «нужен ключ», 0 запросов", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const api = await fakeClaudeApi(context);
		const { page } = await openFakeYoutube(context, true, WORDS_VIDEO);
		await peekFirst(page);
		await word(page, "ran").hover();
		await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
		await word(page, "ran").click();
		await expect(explanation(page)).toHaveText("key needed");
		expect(api).toEqual({
			prepare: 0,
			batch: 0,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
	});
});

test("Gemini: клик по слову — объяснение потоком", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeGeminiApi(context);
		await chooseProvider(context, id, "gemini", GEMINI_KEY);
		const { page } = await openFakeYoutube(context, true, WORDS_VIDEO);
		await peekFirst(page);
		await word(page, "ran").click();
		await expect(explanation(page)).toHaveText(explained("ran"), DICT_LOAD);
		expect(api).toMatchObject({ lookup: 0, explain: 1 });
	});
});

test("Custom API: клик по слову — объяснение потоком", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeCustomApi(context);
		await chooseProvider(context, id, "custom", "sk-test");
		const { page } = await openFakeYoutube(context, true, WORDS_VIDEO);
		await peekFirst(page);
		await word(page, "ran").click();
		await expect(explanation(page)).toHaveText(explained("ran"), DICT_LOAD);
		expect(api).toMatchObject({ lookup: 0, explain: 1 });
	});
});

// Пауза при наведении (этап 14b): мышь едет к середине плашки и обратно в угол — шагами,
// как живая: наведение считается только по настоящему движению.
async function hoverCue(page: Page) {
	const box = await page.getByTestId("cue").boundingBox();
	if (!box) throw new Error("нет плашки");
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
		steps: 5,
	});
}
const leaveCue = (page: Page) => page.mouse.move(5, 5, { steps: 5 });

async function alwaysAt(page: Page, ms: number, text: string) {
	await setPower(page, true, "always");
	await setTime(page, ms);
	await expect(cueText(page)).toHaveText(text);
	await expect.poll(async () => (await state(page)).paused).toBe(false);
}

test("«всегда»: наведение на субтитры ставит паузу, уход — играет дальше", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		await alwaysAt(page, 4200, "Second line.");
		await hoverCue(page);
		await expect.poll(async () => (await state(page)).paused).toBe(true);
		// Стоит, пока мышь на плашке, и фраза та же.
		await page.waitForTimeout(700);
		expect((await state(page)).paused).toBe(true);
		await expect(cueText(page)).toHaveText("Second line.");
		await leaveCue(page);
		await expect.poll(async () => (await state(page)).paused).toBe(false);
	});
});

test("«всегда»: пауза вручную — наведение и уход видео не запускают", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		await alwaysAt(page, 4200, "Second line.");
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
		await hoverCue(page);
		await leaveCue(page);
		await page.waitForTimeout(700);
		expect((await state(page)).paused).toBe(true);
	});
});

test("«всегда»: наша пауза, потом правый Shift и снова пауза — уход мыши её не снимает", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		await alwaysAt(page, 4200, "Second line.");
		await hoverCue(page);
		await expect.poll(async () => (await state(page)).paused).toBe(true);
		// Правый Shift — играть, ещё раз — пауза: это уже пауза пользователя.
		await page.keyboard.press("ShiftRight");
		await expect.poll(async () => (await state(page)).paused).toBe(false);
		await page.keyboard.press("ShiftRight");
		await expect.poll(async () => (await state(page)).paused).toBe(true);
		await leaveCue(page);
		await page.waitForTimeout(700);
		expect((await state(page)).paused).toBe(true);
	});
});

test("«на слух»: наведение паузу не ставит и уход видео не запускает", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		// Пока фраза звучит, наведение её не останавливает.
		await hoverCue(page);
		await expectPausedAtEnd(page, 1);
		await leaveCue(page);
		await page.waitForTimeout(700);
		expect((await state(page)).paused).toBe(true);
	});
});

test("настройка «пауза при наведении»: по умолчанию включена; снята в панели — вкладка не ставит паузу", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openFakeYoutube(context);
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await panel.getByRole("tab", { name: "Settings" }).click();
		await expect(panel.getByTestId("hover-pause")).toBeChecked();
		await panel.getByTestId("hover-pause").uncheck();
		await waitStored(panel, { "words-ex:hover-pause": false });
		await panel.close();

		await page.bringToFront();
		await alwaysAt(page, 4200, "Second line.");
		await hoverCue(page);
		await page.waitForTimeout(700);
		expect((await state(page)).paused).toBe(false);
	});
});

// Плашка и панель плеера по вертикали: > 0 — плашка выше панели, < 0 — заходит на неё.
const cueAboveControls = (page: Page) =>
	page.evaluate(() => {
		const cue = document
			.getElementById("words-ex-overlay")
			?.shadowRoot?.querySelector(".cue")
			?.getBoundingClientRect();
		const bar = document
			.querySelector(".ytp-chrome-bottom")
			?.getBoundingClientRect();
		return cue && bar ? Math.round(bar.top - cue.bottom) : null;
	});

test("субтитры над панелью плеера, пока она видна; панель спряталась (ytp-autohide) — опускаются", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expect.poll(() => cueAboveControls(page)).toBeGreaterThan(0);
		await page.evaluate(() =>
			document.getElementById("movie_player")?.classList.add("ytp-autohide"),
		);
		await expect.poll(() => cueAboveControls(page)).toBeLessThan(0);
		await page.evaluate(() =>
			document.getElementById("movie_player")?.classList.remove("ytp-autohide"),
		);
		await expect.poll(() => cueAboveControls(page)).toBeGreaterThan(0);
	});
});

// Идиомы (этап 16): фразы `e2i` — «We can pull it off.», «She gave up on him.».
const IDIOMS_VIDEO = { id: "e2i", ready: "5 фраз для e2i" };
const IDIOM_TABLE = (line: string) =>
	line.startsWith("We can")
		? [{ expr: "pull off", meaning: "суметь" }]
		: line.startsWith("She gave")
			? [{ expr: "gave up", meaning: "бросила" }]
			: [];
const idiomWords = (page: Page) =>
	page.locator("#words-ex-overlay .w[data-idiom]");
const litWords = (page: Page) => page.locator("#words-ex-overlay .w[data-lit]");

// Этап 34: выражение — золотой текст, сохранённое слово — зелёный; оба светятся.
const GOLD = "rgb(255, 200, 61)";
const WHITE = "rgb(255, 255, 255)";
const GOLD_WORD = { color: GOLD, glow: "rgb(255, 180, 40)" };
const GREEN_WORD = {
	color: "rgb(57, 255, 138)",
	glow: "rgba(57, 255, 138, 0.9)",
};

/**
 * Как нарисовано слово: цвет, цвет свечения (`null` — не светится) и сколько у букв чёрных теней —
 * обводка фона «Outline», их четыре.
 */
function lookOf(color: string, textShadow: string) {
	const shadows = textShadow.match(/rgba?\([^)]*\)/g) ?? [];
	return {
		color,
		glow: shadows.find((c) => !/^rgba?\(0, 0, 0/.test(c)) ?? null,
		outline: shadows.filter((c) => c === "rgb(0, 0, 0)").length,
	};
}
const wordLook = async (page: Page, text: string) => {
	const [color = "", shadow = ""] = await word(page, text).evaluate((el) => {
		const style = getComputedStyle(el);
		return [style.color, style.textShadow];
	});
	return lookOf(color, shadow);
};

/** Оформление субтитров, как из меню по ПКМ: фон плашки, шрифт и цвет реплики. */
async function chooseLook(
	context: BrowserContext,
	page: Page,
	{
		plate = DEFAULT_STYLE.plate,
		font = DEFAULT_STYLE.cue.font,
		color = DEFAULT_STYLE.cue.color,
	}: { plate?: PlateId; font?: FontId; color?: string },
) {
	await storeSettings(context, {
		[SUBTITLE_STYLE_KEY]: {
			...DEFAULT_STYLE,
			plate,
			cue: { ...DEFAULT_STYLE.cue, font, color },
		},
	});
	await expect
		.poll(() =>
			page
				.getByTestId("cue")
				.evaluate((el) => [
					el.dataset.plate,
					el.style.getPropertyValue("--cue-font"),
					el.style.getPropertyValue("--cue-color"),
				]),
		)
		.toEqual([plate, FONTS[font].family, color]);
}

// Вспышки слов реплики пишет сама страница, вместе с видом слова в их первый миг: до следующей
// команды теста вспышка могла бы кончиться.
type Flash = { word: string; color: string; shadow: string };
const recordFlashes = (page: Page) =>
	page.evaluate(() => {
		const log: Flash[] = [];
		(window as unknown as { __flashes: Flash[] }).__flashes = log;
		document
			.querySelector("#words-ex-overlay")
			?.shadowRoot?.addEventListener("animationstart", (e) => {
				const el = e.target as Element;
				if (!el.matches(".w, .idiom")) return;
				for (const animation of el.getAnimations()) animation.currentTime = 0;
				const { color, textShadow } = getComputedStyle(el);
				log.push({ word: el.textContent ?? "", color, shadow: textShadow });
			});
	});
const flashes = async (page: Page) =>
	(
		await page.evaluate(
			() => (window as unknown as { __flashes: Flash[] }).__flashes,
		)
	).map(({ word, color, shadow }) => ({ word, ...lookOf(color, shadow) }));

/** Доля точек цвета `rgb` в рамке каждого слова реплики, по скриншоту `png` плашки. */
const inkOf = (page: Page, png: Buffer, rgb: number[]) =>
	page.getByTestId("cue").evaluate(
		async (cue, { src, rgb }) => {
			const image = new Image();
			image.src = src;
			await image.decode();
			const ctx = new OffscreenCanvas(image.width, image.height).getContext(
				"2d",
			);
			if (!ctx) throw new Error("нет холста");
			ctx.drawImage(image, 0, 0);
			const from = cue.getBoundingClientRect();
			const share: Record<string, number> = {};
			for (const el of cue.querySelectorAll(".w")) {
				const r = el.getBoundingClientRect();
				const { data } = ctx.getImageData(
					r.x - Math.floor(from.x),
					r.y - Math.floor(from.y),
					r.width,
					r.height,
				);
				let same = 0;
				for (let k = 0; k < data.length; k += 4)
					if (rgb.every((c, n) => Math.abs((data[k + n] ?? 0) - c) < 40))
						same++;
				share[el.textContent ?? ""] = same / (data.length / 4);
			}
			return share;
		},
		{ src: `data:image/png;base64,${png.toString("base64")}`, rgb },
	);

async function openIdiomsWithClaude(
	context: BrowserContext,
	id: string,
	options: Parameters<typeof fakeClaudeApi>[1] = {},
) {
	const api = await fakeClaudeApi(context, { idioms: IDIOM_TABLE, ...options });
	await chooseProvider(context, id, "anthropic", TEST_KEY);
	const { page, logs } = await openFakeYoutube(context, true, IDIOMS_VIDEO);
	await expect
		.poll(() => logs.join("\n"))
		.toContain("перевод youtube:e2i:en.human: из кэша 0, переведено 5");
	return { api, page, logs };
}

// «На слух»: ← на фразу `index` (середина её), пауза в конце.
async function peekIdiomCue(page: Page, index: number) {
	const [start, end] = CUES[index] ?? [0, 0];
	await setTime(page, (start + end) / 2 + 400);
	await page.keyboard.press("ArrowLeft");
	await expectPausedAtEnd(page, index);
}

test("идиомы золотые, без подложки: сплошная — одним отрезком, разорванная — без слова в разрыве; перезагрузка — из кэша, 0 запросов", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { api, page, logs } = await openIdiomsWithClaude(context, id);
		await peekIdiomCue(page, 0);
		await expect(idiomWords(page)).toHaveText(["pull", "it", "off"]);
		const pieces = page.locator("#words-ex-overlay .idiom");
		await expect(pieces).toHaveText(["pull it off"]);
		await expect(pieces).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
		await expect(word(page, "it")).toHaveCSS("color", GOLD);
		await peekIdiomCue(page, 1);
		await expect(idiomWords(page)).toHaveText(["gave", "up"]);
		await expect(pieces).toHaveText(["gave up"]);

		const batches = api.batch;
		logs.length = 0;
		await page.reload();
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2i:en.human: из кэша 5, переведено 0");
		await page.locator("video").evaluate((v: HTMLVideoElement) => {
			v.muted = true;
			return v.play();
		});
		await page.mouse.click(5, 715);
		await peekIdiomCue(page, 0);
		await expect(idiomWords(page)).toHaveText(["pull", "it", "off"]);
		expect(api.batch).toBe(batches);
	});
});

test("наведение на «it» в «pull it off» показывает всё выражение и подсвечивает его слова", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { api, page } = await openIdiomsWithClaude(context, id);
		await peekIdiomCue(page, 0);
		await word(page, "it").hover();
		await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
		await expect(page.getByTestId("idiom").locator(".idiom-expr")).toHaveText(
			"pull it off",
		);
		await expect(
			page.getByTestId("idiom").locator(".idiom-meaning"),
		).toHaveText("суметь");
		expect(await popup(page).locator(".ru-word").count()).toBeGreaterThan(0);
		await expect(litWords(page)).toHaveText(["pull", "it", "off"]);

		await word(page, "can").hover();
		await expect(popup(page)).toHaveAttribute("data-word", "can");
		await expect(page.getByTestId("idiom")).toHaveCount(0);
		await expect(litWords(page)).toHaveCount(0);
		expect(api).toMatchObject({ lookup: 0, explain: 0 });
	});
});

// Скриншоты — в `.output/e2e-shots/34/`.
const SHOTS_34 = resolve(".output/e2e-shots/34");

test("Э34: золото одинаково видно на всех шрифтах и фонах; у жёлтых субтитров выражение оранжевое", async () => {
	test.setTimeout(120_000);
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openIdiomsWithClaude(context, id);
		await peekIdiomCue(page, 0);
		await expect(idiomWords(page)).toHaveText(["pull", "it", "off"]);
		await page.mouse.move(5, 5);
		const cue = page.getByTestId("cue");
		// Те же слова без вида выражения — белые: золота должно быть столько же, сколько белого.
		const plain = (on: boolean) =>
			cue.evaluate((el, on) => {
				const root = el.getRootNode() as ShadowRoot;
				root.querySelector("#plain")?.remove();
				if (!on) return;
				const style = document.createElement("style");
				style.id = "plain";
				style.textContent =
					".idiom .w { color: #fff !important; text-shadow: inherit !important; }";
				root.append(style);
			}, on);
		const weak: string[] = [];
		for (const [frame, back] of [
			["dark", "#0b0b10"],
			["light", "#86b4dc"],
		] as const) {
			await cue.evaluate((el, b) => {
				const { host } = el.getRootNode() as ShadowRoot;
				(host as HTMLElement).style.background = b;
			}, back);
			for (const plate of PLATES)
				for (const font of Object.keys(FONTS) as FontId[]) {
					await chooseLook(context, page, { plate, font });
					const name = `${frame}-${plate}-${font}`;
					const gold = await inkOf(
						page,
						await cue.screenshot({ path: `${SHOTS_34}/${name}.png` }),
						[255, 200, 61],
					);
					await plain(true);
					const white = await inkOf(
						page,
						await cue.screenshot(),
						[255, 255, 255],
					);
					await plain(false);
					for (const text of ["pull", "it", "off"]) {
						const share = (gold[text] ?? 0) / (white[text] ?? 0);
						if (!(share > 0.9 && share < 2))
							weak.push(`${name} ${text}: ${share}`);
					}
					if (gold.We || gold.can) weak.push(`${name}: золото у «We can»`);
				}
		}
		expect(weak).toEqual([]);

		await chooseLook(context, page, { color: "#ffd84d" });
		expect(await wordLook(page, "pull")).toEqual({
			...GOLD_WORD,
			color: "rgb(255, 138, 31)",
			outline: 0,
		});
	});
});

test("Э34: выражение светится само, без вспышки; «+» — вспышка и зелёное свечение, ✓ — снова золото; обводка «Outline» на месте всё время", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openIdiomsWithClaude(context, id);
		await recordFlashes(page);
		const gold = { ...GOLD_WORD, outline: 4 };
		const green = { ...GREEN_WORD, outline: 4 };
		await peekIdiomCue(page, 0);
		await chooseLook(context, page, { plate: "outline" });
		for (const text of ["pull", "it", "off"])
			expect(await wordLook(page, text)).toEqual(gold);
		expect(await wordLook(page, "We")).toEqual({
			color: WHITE,
			glow: null,
			outline: 4,
		});
		// Вторая фраза с выражением подряд.
		await page.keyboard.press("Space");
		await peekIdiomCue(page, 1);
		await expect(idiomWords(page)).toHaveText(["gave", "up"]);
		expect(await wordLook(page, "gave")).toEqual(gold);
		expect(await flashes(page)).toEqual([]);

		await word(page, "up").hover();
		await expect(page.getByTestId("idiom")).toBeVisible(DICT_LOAD);
		await add(page).click();
		await expect(savedWords(page)).toHaveText(["gave", "up"]);
		// Первый миг вспышки: слово белое, ореол зелёный, обводка букв не пропала.
		const flash = {
			color: WHITE,
			glow: "rgba(57, 255, 138, 0.95)",
			outline: 4,
		};
		await expect
			.poll(() => flashes(page))
			.toEqual([
				{ word: "gave", ...flash },
				{ word: "up", ...flash },
			]);
		await expect.poll(() => wordLook(page, "gave")).toEqual(green);
		await expect.poll(() => wordLook(page, "up")).toEqual(green);

		await added(page).click();
		await expect(savedWords(page)).toHaveCount(0);
		expect(await wordLook(page, "gave")).toEqual(gold);
		expect(await flashes(page)).toHaveLength(2);
	});
});

test("Э34: слово из Words внутри выражения — зелёное, остальные золотые; под мышью — синяя подложка; ещё не сказанное приглушено", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await importKnownPack(panel, wordsPack([{ term: "pull" }]));
		await panel.close();
		const { page } = await openIdiomsWithClaude(context, id, {
			idioms: (line) =>
				line.startsWith("So we")
					? [{ expr: "went down", meaning: "спустились" }]
					: IDIOM_TABLE(line),
		});
		await peekIdiomCue(page, 0);
		await expect(savedWords(page)).toHaveText(["pull"], DICT_LOAD);
		const gold = { ...GOLD_WORD, outline: 0 };
		const look = async () => [
			await wordLook(page, "pull"),
			await wordLook(page, "it"),
			await wordLook(page, "off"),
		];
		const both = [{ ...GREEN_WORD, outline: 0 }, gold, gold];
		expect(await look()).toEqual(both);
		await word(page, "it").hover();
		await expect(litWords(page)).toHaveText(["pull", "it", "off"]);
		for (const text of ["pull", "it", "off"])
			await expect(word(page, text)).toHaveCSS(
				"background-color",
				"rgba(37, 99, 235, 0.45)",
			);
		expect(await look()).toEqual(both);
		await page.close();

		// Автосубтитры: «went» сказано в 1600 мс, «down» — в 1900 мс.
		const asr = await openFakeYoutube(context, false, ASR);
		await setPower(asr.page, true, "always");
		await expect
			.poll(() => asr.logs.join("\n"))
			.toContain("перевод youtube:e2asr:en.asr: из кэша 0, переведено 2");
		await asr.page
			.locator("video")
			.evaluate((v: HTMLVideoElement) => v.pause());
		await setTime(asr.page, 1750);
		await expect(idiomWords(asr.page)).toHaveText(["went", "down"]);
		await expect(word(asr.page, "down")).toHaveCSS("opacity", "0.45");
		await expect(word(asr.page, "went")).toHaveCSS("opacity", "1");
		expect(await wordLook(asr.page, "went")).toEqual(gold);
		expect(await wordLook(asr.page, "down")).toEqual(gold);
	});
});

test("без ключа (Chrome): идиом нет", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true, IDIOMS_VIDEO);
		await peekIdiomCue(page, 0);
		await expect(idiomWords(page)).toHaveCount(0);
		await word(page, "it").hover();
		await expect(popup(page)).toHaveAttribute("data-word", "it");
		await expect(page.getByTestId("idiom")).toHaveCount(0);
	});
});

// Выделение мышью (этап 16b): протяжка от первого слова до второго.
async function dragWords(page: Page, from: string, to: string) {
	const a = await word(page, from).boundingBox();
	const b = await word(page, to).boundingBox();
	if (!a || !b) throw new Error("нет слова");
	await page.mouse.move(a.x + 2, a.y + a.height / 2);
	await page.mouse.down();
	await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2, { steps: 6 });
	await page.mouse.up();
}

test("выделение двух слов — перевод словосочетания из словаря; уход мыши закрывает", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true, IDIOMS_VIDEO);
		await peekIdiomCue(page, 2);
		await dragWords(page, "figured", "out");
		await expect(popup(page)).toHaveAttribute("data-phrase", "");
		await expect(popup(page)).toHaveAttribute("data-word", "figured out");
		await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
		const lines = await popup(page).locator(".ru-word").allTextContents();
		expect(lines.length).toBeGreaterThanOrEqual(1);
		expect(lines.length).toBeLessThanOrEqual(3);
		expect(lines[0]).not.toBe("");
		await expect(litWords(page)).toHaveText(["figured", "out"]);
		expect((await state(page)).paused).toBe(true);
		await page.mouse.move(5, 5);
		await expect(popup(page)).toHaveCount(0);
		await expect(litWords(page)).toHaveCount(0);
	});
});

test("выделение без статьи в словаре — перевод Chrome", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true, IDIOMS_VIDEO);
		// Пакет Chrome скачивается по клику на кнопку: слово без статьи переводится, когда он готов.
		await expect.poll(() => translatedLines(page)).toBeGreaterThan(0);
		await peekIdiomCue(page, 2);
		await dragWords(page, "the", "truth");
		await expect(popup(page)).toHaveAttribute(
			"data-state",
			"unknown",
			DICT_LOAD,
		);
		await expect(popup(page).locator(".ru-word")).toHaveText("ru: the truth");
	});
});

test("выделение «pull it off» с разрывом — статья pull off", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true, IDIOMS_VIDEO);
		await peekIdiomCue(page, 0);
		await dragWords(page, "pull", "off");
		await expect(popup(page)).toHaveAttribute("data-word", "pull it off");
		await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
		await expect(litWords(page)).toHaveText(["pull", "it", "off"]);
	});
});

test("протяжка — 0 запросов; клик внутри выделения — объяснение с упором на словосочетание; слово вне него — обычный попап", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { api, page } = await openIdiomsWithClaude(context, id);
		await peekIdiomCue(page, 2);
		await dragWords(page, "figured", "out");
		await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
		await page.waitForTimeout(500);
		expect(api).toMatchObject({ lookup: 0, explain: 0 });

		await word(page, "figured").click();
		await expect(explanation(page)).toHaveText(
			"Объяснение (figured out): He figured out the truth.",
			{ timeout: 4000 },
		);
		expect(api.explain).toBe(1);
		await expect(popup(page)).toHaveAttribute("data-phrase", "");

		await word(page, "He").hover();
		await expect(popup(page)).toHaveAttribute("data-word", "He");
		await expect(popup(page)).not.toHaveAttribute("data-phrase", "");
		await expect(explanation(page)).toHaveCount(0);
		expect((await state(page)).paused).toBe(true);
	});
});

// Коллекция слов (этап 17): кнопка «+», подсветка, ✓ и список в панели. Фразы `e2s`:
// «Tyler ran away.», «They run every day.», «She runs and gave up.».
const SAVED_VIDEO = { id: "e2s", ready: "5 фраз для e2s" };
const add = (page: Page) => page.getByTestId("word-add");
const added = (page: Page) => page.getByTestId("word-added");
const savedWords = (page: Page) =>
	page.locator("#words-ex-overlay .w[data-saved]");

// Идиом нет: иначе «Tyler ran» стала бы выражением и попап был бы другим.
async function openSavedWithClaude(
	context: BrowserContext,
	id: string,
	options: Parameters<typeof fakeClaudeApi>[1] = {},
) {
	const api = await fakeClaudeApi(context, { idioms: () => [], ...options });
	await chooseProvider(context, id, "anthropic", TEST_KEY);
	const { page, logs } = await openFakeYoutube(context, true, SAVED_VIDEO);
	await expect
		.poll(() => logs.join("\n"))
		.toContain("перевод youtube:e2s:en.human: из кэша 0, переведено 5");
	return { api, page, logs };
}

// Наводим на слово, ждём карточку (первая загрузка словаря — секунды) и жмём «+».
async function saveWord(page: Page, text: string) {
	await word(page, text).hover();
	await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
	await add(page).click();
	await expect(added(page)).toBeVisible();
}

const meaningOf = async (context: BrowserContext) =>
	(await readWords(context))[0]?.meaning;

test("«+»: сразу ✓ со вспышкой, формы нет; слово со всеми полями, значение в сцене заменяет словарное", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { api, page } = await openSavedWithClaude(context, id, {
			sceneDelayMs: 500,
		});
		await peekIdiomCue(page, 0);
		await saveWord(page, "ran");
		await expect(added(page)).toHaveAttribute("data-fresh", "");
		await expect(add(page)).toHaveCount(0);
		await expect(popup(page)).toBeVisible();
		await expect(popup(page).locator("input")).toHaveCount(0);
		await expect(word(page, "ran")).toHaveAttribute("data-fresh", "true");
		expect((await state(page)).paused).toBe(true);
		// До ответа LLM — переводы словаря, потом значение в сцене.
		expect(await meaningOf(context)).toMatch(/^бегать/);
		// Сначала начальная форма из словаря, потом от LLM; попап остаётся прежним.
		expect((await readWords(context))[0]?.term).toBe("run");
		await expect.poll(() => meaningOf(context)).toBe("в сцене: ran");
		await expect(word(page, "ran")).toBeVisible();
		await expect(popup(page)).toContainText("бегать");
		const rows = await readWords(context);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			videoKey: "youtube:e2s",
			cueId: "0",
			startMs: 1000,
			endMs: 3000,
			term: "base-ran",
			lemmas: ["run", "base-ran"],
			example: "Tyler ran away.",
			exampleTranslation: "claude: Tyler ran away.",
		});
		expect(rows[0]?.generalMeanings).toEqual(
			expect.arrayContaining([expect.any(String)]),
		);
		expect(api.lookup).toBe(1);
		await expect
			.poll(async () =>
				(await readUsage(context, "youtube:e2s")).map((row) => row.kind),
			)
			.toContain("lookup");
	});
});

test("двойной клик — одно слово; попап на сохранённом слове — ✓ без вспышки", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
		await peekIdiomCue(page, 0);
		await word(page, "ran").hover();
		await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
		await add(page).dblclick();
		await expect(added(page)).toBeVisible();
		expect(await readWords(context)).toHaveLength(1);
		await page.mouse.move(5, 5);
		await expect(popup(page)).toHaveCount(0);
		await word(page, "ran").hover();
		await expect(added(page)).toBeVisible();
		await expect(added(page)).not.toHaveAttribute("data-fresh", /.*/);
	});
});

test("нажатие на ✓ убирает слово: снова «+», подсветки нет, запись удалена; «+» сохраняет заново", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
		await peekIdiomCue(page, 0);
		await saveWord(page, "ran");
		await added(page).click();
		await expect(add(page)).toBeVisible();
		await expect(word(page, "ran")).not.toHaveAttribute("data-saved", /.*/);
		await expect(popup(page)).toBeVisible();
		await expect.poll(async () => (await readWords(context)).length).toBe(0);
		await add(page).click();
		await expect(added(page)).toHaveAttribute("data-fresh", "");
		expect(await readWords(context)).toHaveLength(1);
	});
});

test("без ключа (Chrome): значение из словаря, запросов нет", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const api = await fakeClaudeApi(context);
		const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
		await peekIdiomCue(page, 0);
		await saveWord(page, "ran");
		expect(await meaningOf(context)).toMatch(/^бегать/);
		expect(api).toEqual({
			prepare: 0,
			batch: 0,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
	});
});

test("сохранённое слово зелёное во всех формах (ran / run / runs) и после перезагрузки", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, logs } = await openSavedWithClaude(context, id);
		await peekIdiomCue(page, 0);
		await saveWord(page, "ran");
		await expect(word(page, "ran")).toHaveAttribute("data-saved", "true");
		// После вспышки слово остаётся зелёным.
		await expect(word(page, "ran")).toHaveCSS("color", "rgb(57, 255, 138)");
		await page.mouse.move(5, 5);
		// ← на паузе подсмотра идёт на фразу раньше: сначала продолжаем просмотр.
		await page.keyboard.press("Space");
		await peekIdiomCue(page, 1);
		await expect(savedWords(page)).toHaveText(["run"]);
		await expect(word(page, "They")).not.toHaveAttribute("data-saved", /.*/);
		await page.keyboard.press("Space");
		await peekIdiomCue(page, 2);
		await expect(savedWords(page)).toHaveText(["runs"]);

		logs.length = 0;
		await page.reload();
		await expect.poll(() => logs.join("\n")).toContain(SAVED_VIDEO.ready);
		await page.locator("video").evaluate((v: HTMLVideoElement) => {
			v.muted = true;
			return v.play();
		});
		await page.mouse.click(5, 715);
		await page.keyboard.press("Space");
		await peekIdiomCue(page, 1);
		await expect(savedWords(page)).toHaveText(["run"]);
	});
});

test("слово сохранено в другой реплике: сразу ✓, надписей нет; ✓ убирает его и там", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openSavedWithClaude(context, id);
		await peekIdiomCue(page, 0);
		await saveWord(page, "ran");
		await page.mouse.move(5, 5);

		// ← на паузе подсмотра идёт на фразу раньше: сначала продолжаем просмотр.
		await page.keyboard.press("Space");
		await peekIdiomCue(page, 1);
		await word(page, "run").hover();
		await expect(added(page)).toBeVisible(DICT_LOAD);
		await expect(added(page)).not.toHaveAttribute("data-fresh", /.*/);
		await expect(add(page)).toHaveCount(0);
		await expect(popup(page)).not.toContainText("уже есть");
		await added(page).click();
		await expect(add(page)).toBeVisible();
		await expect.poll(async () => (await readWords(context)).length).toBe(0);
	});
});

test("автосубтитры: «+» даёт ✓ и вспышку, ✓ убирает; знаки препинания загораются со своим словом", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context, { idioms: () => [] });
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { page, logs } = await openFakeYoutube(context, true, ASR);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2asr:en.asr: из кэша 0, переведено 2");
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText(
			"So we went down there and then nobody came back.",
		);
		// В самом начале фразы слова ещё впереди — точка приглушена вместе с «back».
		const dot = page.locator("#words-ex-overlay .mark").last();
		await expect(dot).toHaveText(".");
		await expect(word(page, "back")).toHaveAttribute("data-ahead", "true");
		await expect(dot).toHaveAttribute("data-ahead", "true");
		await expect
			.poll(async () => (await state(page)).paused, { timeout: 10_000 })
			.toBe(true);
		await expect(word(page, "back")).not.toHaveAttribute("data-ahead", /.*/);
		await expect(dot).not.toHaveAttribute("data-ahead", /.*/);

		await saveWord(page, "went");
		await expect(added(page)).toHaveAttribute("data-fresh", "");
		await expect(word(page, "went")).toHaveAttribute("data-fresh", "true");
		expect(await readWords(context)).toHaveLength(1);
		await added(page).click();
		await expect(add(page)).toBeVisible();
		await expect(word(page, "went")).not.toHaveAttribute("data-saved", /.*/);
		await expect.poll(async () => (await readWords(context)).length).toBe(0);
		expect(api.prepare).toBe(1);
	});
});

test("словосочетание: «gave up» сохраняется целиком, оба слова зелёные", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		// Без ключа: начальная форма из словаря, LLM её не заменит.
		const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
		await peekIdiomCue(page, 2);
		await dragWords(page, "gave", "up");
		await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
		await add(page).click();
		await expect(added(page)).toBeVisible();
		expect((await readWords(context))[0]).toMatchObject({
			term: "give up",
			lemmas: ["give up"],
		});
		await expect(savedWords(page)).toHaveText(["gave", "up"]);
	});
});

test("идиома: на «it» сохраняется всё выражение со значением от LLM, без запроса значения", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { api, page } = await openIdiomsWithClaude(context, id);
		await peekIdiomCue(page, 0);
		await word(page, "it").hover();
		await expect(page.getByTestId("idiom")).toBeVisible(DICT_LOAD);
		await expect(add(page)).toBeVisible(DICT_LOAD);
		await add(page).click();
		await expect(added(page)).toBeVisible();
		expect((await readWords(context))[0]).toMatchObject({
			term: "pull off",
			meaning: "суметь",
		});
		await page.waitForTimeout(300);
		expect(api.lookup).toBe(0);
		await expect(savedWords(page)).toHaveText(["pull", "it", "off"]);
	});
});

test("артикль: кнопки «+» нет", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true, WORDS_VIDEO);
		// Вторая фраза `e2w` — «Second line.» / «Is a test.».
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expectPausedAtEnd(page, 1);
		await word(page, "a").hover();
		await expect(popup(page)).toHaveAttribute("data-state", "note", DICT_LOAD);
		await expect(add(page)).toHaveCount(0);
	});
});

test("панель: слово появляется без перезагрузки, со временем и статусом", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
		const panel = await openEpisodePanel(context, id, "youtube:e2s");
		await expect(panel.getByTestId("words-empty")).toBeVisible();
		await page.bringToFront();
		await peekIdiomCue(page, 0);
		await saveWord(page, "ran");
		await expect(panel.getByTestId("word-row")).toHaveCount(1);
		await expect(panel.getByTestId("words-empty")).toHaveCount(0);
		await expect(panel.getByTestId("word-term")).toHaveText("run");
		await expect(panel.getByTestId("word-meaning")).toHaveText(/^бегать/);
		await expect(panel.getByTestId("word-time")).toHaveText("0:01");
		await expect(panel.getByTestId("word-status")).toHaveText("saved");
	});
});

test("панель: правка значения; Esc и пустой текст ничего не меняют", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
		const panel = await openEpisodePanel(context, id, "youtube:e2s");
		await page.bringToFront();
		await peekIdiomCue(page, 0);
		await saveWord(page, "ran");
		const before = await meaningOf(context);

		await panel.getByTestId("word-edit").click();
		const input = panel.getByTestId("word-meaning-input");
		await input.fill("сбежал");
		await input.press("Escape");
		await expect(panel.getByTestId("word-meaning")).toHaveText(String(before));

		await panel.getByTestId("word-edit").click();
		await input.fill("   ");
		await input.press("Enter");
		await expect(input).toBeVisible();
		expect(await meaningOf(context)).toBe(before);

		await input.fill("сбежал");
		await input.press("Enter");
		await expect(panel.getByTestId("word-meaning")).toHaveText("сбежал");
		expect((await readWords(context))[0]).toMatchObject({
			term: "run",
			lemmas: ["run"],
			meaning: "сбежал",
		});
	});
});

test("панель: правка важнее значения в сцене, пришедшего позже", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openSavedWithClaude(context, id, {
			sceneDelayMs: 2000,
		});
		const panel = await openEpisodePanel(context, id, "youtube:e2s");
		await page.bringToFront();
		await peekIdiomCue(page, 0);
		await saveWord(page, "ran");
		await panel.getByTestId("word-edit").click();
		await panel.getByTestId("word-meaning-input").fill("своё");
		await panel.getByTestId("word-meaning-input").press("Enter");
		await expect.poll(() => meaningOf(context)).toBe("своё");
		await expect
			.poll(
				async () =>
					(await readUsage(context, "youtube:e2s")).filter(
						(row) => row.kind === "lookup",
					).length,
				{ timeout: 5000 },
			)
			.toBe(1);
		await page.waitForTimeout(300);
		expect(await meaningOf(context)).toBe("своё");
	});
});

test("панель: удаление снимает подсветку на странице и возвращает «+»", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
		const panel = await openEpisodePanel(context, id, "youtube:e2s");
		await page.bringToFront();
		await peekIdiomCue(page, 0);
		await saveWord(page, "ran");
		await expect(word(page, "ran")).toHaveAttribute("data-saved", "true");
		await panel.getByTestId("word-delete").click();
		await expect(panel.getByTestId("words-empty")).toBeVisible();
		expect(await readWords(context)).toHaveLength(0);
		await expect(word(page, "ran")).not.toHaveAttribute("data-saved", /.*/);
		await expect(add(page)).toBeVisible();
	});
});

test("панель: прошлая серия выбирается и без открытого видео; блоков субтитров у неё нет", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
		await peekIdiomCue(page, 0);
		await saveWord(page, "ran");
		await expect
			.poll(() => readDb(context, "videos", "youtube:e2s"))
			.toBeTruthy();
		await page.close();

		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await expect(panel.getByTestId("episode-empty")).toBeVisible();
		await panel.getByTestId("episode-picker").selectOption("youtube:e2s");
		await expect(panel.getByTestId("word-term")).toHaveText("run");
		await expect(panel.getByTestId("episode-subtitles")).toHaveCount(0);
	});
});

test("перезапуск браузера: слово с правкой на месте, субтитры подсвечены", async () => {
	test.setTimeout(90_000);
	const profile = await mkdtemp(join(tmpdir(), "words-ex-profile-"));
	try {
		await withExtension(
			BUILD_DIR,
			async (context, id) => {
				const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
				const panel = await openEpisodePanel(context, id, "youtube:e2s");
				await page.bringToFront();
				await peekIdiomCue(page, 0);
				await saveWord(page, "ran");
				await panel.getByTestId("word-edit").click();
				await panel.getByTestId("word-meaning-input").fill("сбежал");
				await panel.getByTestId("word-meaning-input").press("Enter");
				await expect.poll(() => meaningOf(context)).toBe("сбежал");
			},
			profile,
		);
		await withExtension(
			BUILD_DIR,
			async (context, id) => {
				const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
				const panel = await openEpisodePanel(context, id, "youtube:e2s");
				await expect(panel.getByTestId("word-term")).toHaveText("run");
				await expect(panel.getByTestId("word-meaning")).toHaveText("сбежал");
				await page.bringToFront();
				await peekIdiomCue(page, 0);
				await expect(savedWords(page)).toHaveText(["ran"]);
			},
			profile,
		);
	} finally {
		await rm(profile, { recursive: true, force: true });
	}
});

test("дневник: цикл С1 — ← ← ↓ → → ↓ дают верные счётчики", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 1);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("First line.");
		await expectPausedAtEnd(page, 0);
		await page.keyboard.press("ArrowDown");
		await expect
			.poll(() => peekCounts(context))
			.toMatchObject({ "First line.": 2 });
		await expectPausedAtEnd(page, 0);
		await page.keyboard.press("ArrowRight");
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 1);
		await page.keyboard.press("ArrowRight");
		await expect(cueText(page)).toHaveText("Third line.");
		await expectPausedAtEnd(page, 2);
		await page.keyboard.press("ArrowDown");
		await expect
			.poll(() => peekCounts(context))
			.toEqual({
				"First line.": 2,
				"Second line.": 2,
				"Third line.": 1,
			});
		const rows = await readPeeks(context);
		const second = rows.find((row) => row.text === "Second line.");
		expect(second).toMatchObject({
			videoKey: "youtube:e2e",
			startMs: 4000,
			endMs: 6000,
			selected: true,
		});
		expect(second?.trackKey).toContain("youtube:e2e");
	});
});

test("дневник: → не записывает фразу, которая ещё не звучала", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		await setTime(page, 2500);
		await page.keyboard.press("ArrowRight");
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 1);
		await page.waitForTimeout(300);
		expect(await readPeeks(context)).toEqual([]);

		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("First line.");
		await expectPausedAtEnd(page, 0);
		await page.keyboard.press("ArrowRight");
		await expect(cueText(page)).toHaveText("Second line.");
		await expect
			.poll(() => peekCounts(context))
			.toEqual({
				"First line.": 1,
				"Second line.": 1,
			});
	});
});

test("дневник: в «всегда» клавиши не пишут", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		await setPower(page, true, "always");
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("ArrowDown");
		await page.waitForTimeout(300);
		expect(await readPeeks(context)).toEqual([]);
	});
});

// Одна фраза в дневнике: «Second line.», ×1, видео стоит в её конце.
async function peekSecondLine(page: Page) {
	await setTime(page, 5500);
	await page.keyboard.press("ArrowLeft");
	await expect(cueText(page)).toHaveText("Second line.");
	await expectPausedAtEnd(page, 1);
}

test("панель: фразы появляются без перезагрузки, по времени, со счётчиком", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openFakeYoutube(context);
		const panel = await openEpisodePanel(context, id, "youtube:e2e");
		await expect(panel.getByTestId("peeks-empty")).toBeVisible();
		await page.bringToFront();
		await peekSecondLine(page);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("First line.");
		await expectPausedAtEnd(page, 0);
		await page.keyboard.press("ArrowDown");
		await expect(panel.getByTestId("peek-count")).toHaveText(["×2", "×1"]);
		await expect(panel.getByTestId("peek-text")).toHaveText([
			"First line.",
			"Second line.",
		]);
		await expect(panel.getByTestId("peek-time")).toHaveText(["0:01", "0:04"]);
		await expect(panel.getByTestId("peeks-title")).toHaveText(
			"Missed by ear 2",
		);
		await expect(panel.getByTestId("peeks-empty")).toHaveCount(0);
		for (const box of await panel.getByTestId("peek-selected").all())
			await expect(box).toBeChecked();
	});
});

test("панель: снятая галочка сохраняется и не сбрасывается новым нажатием", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openFakeYoutube(context);
		const panel = await openEpisodePanel(context, id, "youtube:e2e");
		await page.bringToFront();
		await peekSecondLine(page);
		await expect(panel.getByTestId("peek-row")).toHaveCount(1);
		await panel.getByTestId("peek-selected").uncheck();
		await expect
			.poll(async () => (await readPeeks(context))[0]?.selected)
			.toBe(false);
		await page.keyboard.press("ArrowDown");
		await expect(panel.getByTestId("peek-count")).toHaveText("×2");
		await expect(panel.getByTestId("peek-selected")).not.toBeChecked();
	});
});

test("панель: «Проиграть» на слух откатывает, играет и встаёт в конце; счётчик тот же", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openFakeYoutube(context);
		const panel = await openEpisodePanel(context, id, "youtube:e2e");
		await page.bringToFront();
		await peekSecondLine(page);
		await page.keyboard.press("Space");
		await expect(cueText(page)).toHaveCount(0);

		await panel.getByTestId("peek-play").click();
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 1);
		await page.waitForTimeout(300);
		expect((await readPeeks(context))[0]?.count).toBe(1);

		await page.keyboard.press("Space");
		await expect(cueText(page)).toHaveCount(0);
		await expect.poll(async () => (await state(page)).paused).toBe(false);
	});
});

test("панель: «Проиграть» в «всегда» откатывает и играет дальше", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openFakeYoutube(context);
		const panel = await openEpisodePanel(context, id, "youtube:e2e");
		await page.bringToFront();
		await peekSecondLine(page);
		await setPower(page, true, "always");
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());

		await panel.getByTestId("peek-play").click();
		await expect(cueText(page)).toHaveText("Second line.");
		await expect
			.poll(async () => {
				const { ms, paused } = await state(page);
				return ms > 6500 && !paused;
			})
			.toBe(true);
		expect((await readPeeks(context))[0]?.count).toBe(1);
	});
});

test("панель: «Проиграть» погашена на выключенном расширении", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openFakeYoutube(context);
		const panel = await openEpisodePanel(context, id, "youtube:e2e");
		await page.bringToFront();
		await peekSecondLine(page);
		await expect(panel.getByTestId("peek-play")).toBeEnabled();
		await setPower(page, false);
		await expect(panel.getByTestId("peek-play")).toBeDisabled();
		await expect(panel.getByTestId("peek-text")).toHaveText("Second line.");
	});
});

test("перезапуск браузера: счётчики и снятая галочка на месте", async () => {
	test.setTimeout(90_000);
	const profile = await mkdtemp(join(tmpdir(), "words-ex-profile-"));
	try {
		await withExtension(
			BUILD_DIR,
			async (context, id) => {
				const { page } = await openFakeYoutube(context);
				const panel = await openEpisodePanel(context, id, "youtube:e2e");
				await page.bringToFront();
				await peekSecondLine(page);
				await panel.getByTestId("peek-selected").uncheck();
				await expect
					.poll(async () => (await readPeeks(context))[0]?.selected)
					.toBe(false);
			},
			profile,
		);
		await withExtension(
			BUILD_DIR,
			async (context, id) => {
				await openFakeYoutube(context);
				const panel = await openEpisodePanel(context, id, "youtube:e2e");
				await expect(panel.getByTestId("peek-count")).toHaveText("×1");
				await expect(panel.getByTestId("peek-selected")).not.toBeChecked();
			},
			profile,
		);
	} finally {
		await rm(profile, { recursive: true, force: true });
	}
});

// Фразы `e2s`: 0 «Tyler ran away.» — в ней слово «ran», 1 — без слова.
// Слово «ran» из реплики 0, затем реплика 1 без слова: в дневнике две фразы, карточка одна.
async function saveRanAndPeekNext(page: Page) {
	await peekIdiomCue(page, 0);
	await saveWord(page, "ran");
	await page.mouse.move(5, 5);
	await page.keyboard.press("Space");
	await peekIdiomCue(page, 1);
}

test("экспорт субтитров: формат и язык — один файл; что за файл и его имя видно заранее", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await openSavedWithClaude(context, id);
		const panel = await openEpisodePanel(context, id, "youtube:e2s");
		await spyDownloads(panel);
		const note = panel.getByTestId("subtitles-note");
		const file = panel.getByTestId("subtitles-file");
		const download = async (n: number) => {
			await panel.getByTestId("subtitles-button").click();
			// Первый экспорт ждёт словарь в фоне (lookupWord): под нагрузкой дольше 5 с.
			await expect
				.poll(async () => (await readDownloads(panel)).length, {
					timeout: 15_000,
				})
				.toBe(n);
			return (await readDownloads(panel))[n - 1];
		};

		// По умолчанию — SRT с переводом.
		await expect(panel.getByTestId("subtitles-format-srt")).toBeChecked();
		await expect(panel.getByTestId("subtitles-about")).toContainText("VLC");
		await expect(file).toHaveText(/\.en-ru\.srt$/);
		const both = await download(1);
		await expect(note).toContainText("5 of 5 lines are translated");
		expect(both?.name).toMatch(/\.en-ru\.srt$/);
		expect(both?.text).toContain("Tyler ran away.\nclaude: Tyler ran away.");

		await panel.getByTestId("subtitles-lang-orig").check();
		await expect(file).toHaveText(/\.en\.srt$/);
		const en = await download(2);
		expect(en?.text).toContain(
			"1\n00:00:01,000 --> 00:00:03,000\nTyler ran away.",
		);

		// Markdown — без выбора языка.
		await panel.getByTestId("subtitles-format-md").check();
		await expect(panel.getByTestId("subtitles-lang-orig")).toHaveCount(0);
		await expect(file).toHaveText(/\.md$/);
		const md = await download(3);
		expect(md?.text).toContain("&t=1s");
		expect(md?.text).toContain("*claude: Tyler ran away.*");

		// Выбор панель помнит.
		await panel.reload();
		await expect(panel.getByTestId("subtitles-format-md")).toBeChecked();
	});
});

test("экспорт субтитров: текст оригинала и перевода, зелёные и новые слова", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openSavedWithClaude(context, id);
		await peekIdiomCue(page, 0);
		await saveWord(page, "ran");
		await expect.poll(() => meaningOf(context)).toBe("в сцене: ran");
		const panel = await openEpisodePanel(context, id, "youtube:e2s");
		await spyDownloads(panel);
		const download = async (n: number) => {
			await panel.getByTestId("subtitles-button").click();
			await expect
				.poll(async () => (await readDownloads(panel)).length)
				.toBe(n);
			return (await readDownloads(panel))[n - 1];
		};
		await panel.getByTestId("subtitles-format-txt").check();
		await panel.getByTestId("subtitles-lang-both").check();
		const text = await download(1);
		expect(text?.name).toMatch(/\.en-ru\.txt$/);
		expect(text?.text).toContain(
			"Tyler ran away.\nclaude: Tyler ran away.\n\n",
		);
		await panel.getByTestId("subtitles-format-words").check();
		await panel.getByTestId("subtitles-list-new").check();
		const fresh = await download(2);
		expect(fresh?.name).toMatch(/\.new-words\.txt$/);
		expect(fresh?.text).toMatch(/^\S+ — в сцене: ran\n$/);
		await panel.getByTestId("subtitles-list-all").check();
		const all = await download(3);
		expect(all?.name).toMatch(/\.words\.txt$/);
		expect(all?.text).toContain("— в сцене: ran");
	});
});

test("панель: «Words» и «Missed by ear» по умолчанию свёрнуты, раскрытые — помнятся", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openSavedWithClaude(context, id);
		await peekIdiomCue(page, 0);
		await saveWord(page, "ran");
		const panel = await openEpisodePanel(context, id, "youtube:e2s");
		const url = new URL(panel.url());
		url.searchParams.set("folded", "");
		await panel.evaluate(() => localStorage.clear());
		await panel.goto(url.toString());
		await expect(panel.getByTestId("words-title-fold")).not.toHaveAttribute(
			"open",
		);
		await expect(panel.getByTestId("peeks-title-fold")).not.toHaveAttribute(
			"open",
		);
		await expect(panel.getByTestId("word-row")).toBeHidden();
		await expect(panel.getByTestId("words-title")).toHaveText("Words 1");
		await panel.getByTestId("words-title").click();
		await expect(panel.getByTestId("word-row")).toBeVisible();
		await panel.reload();
		await expect(panel.getByTestId("word-row")).toBeVisible();
		await expect(panel.getByTestId("peeks-title-fold")).not.toHaveAttribute(
			"open",
		);
	});
});

test("экспорт субтитров: сбой скачивания — сообщение в панели", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await openSavedWithClaude(context, id);
		const panel = await openEpisodePanel(context, id, "youtube:e2s");
		await spyDownloads(panel, "диск полон");
		await panel.getByTestId("subtitles-button").click();
		// Черновик собирает фон, а он в первые секунды грузит словарь.
		await expect(panel.getByTestId("subtitles-error")).toContainText(
			"диск полон",
			DICT_LOAD,
		);
	});
});

const collectButton = (panel: Page) => panel.getByTestId("collect-button");

test("собрать аудио: 5 фраз — клипы в БД, ключи у фраз, видео на месте", async () => {
	// Подсмотр пяти фраз и сбор на 1×: ~3,4 с на фразу.
	test.setTimeout(90_000);
	await withExtension(
		BUILD_DIR,
		async (context, id) => {
			const { page } = await openFakeYoutube(context);
			for (let i = 0; i < CUES.length; i++) await peekIdiomCue(page, i);
			const origin = (await state(page)).ms;
			await useTone(context);
			const panel = await openEpisodePanel(context, id, "youtube:e2e");
			await expect(panel.getByTestId("collect-missing")).toHaveText(
				"No audio: 5",
			);
			await expect(collectButton(panel)).toBeEnabled({ timeout: 10_000 });
			await collectButton(panel).click();
			await page.bringToFront();

			await expect
				.poll(async () => (await readAudio(context)).length, {
					timeout: 60_000,
				})
				.toBe(5);
			const clips = await readAudio(context);
			for (const clip of clips) {
				expect(clip.seconds).toBeGreaterThan(2.2);
				expect(clip.seconds).toBeLessThan(2.6);
				expect(clip.bytes.byteLength).toBeGreaterThan(1000);
			}
			const peeks = await readPeeks(context);
			const keys = peeks.map((p) => String(p.audioKey));
			expect(new Set(keys).size).toBe(5);
			expect(keys.every((key) => clips.some((clip) => clip.id === key))).toBe(
				true,
			);

			await panel.bringToFront();
			await expect(panel.getByTestId("collect-progress")).toContainText(
				"Collected 5 of 5, failed 0",
			);
			await expect(panel.getByTestId("collect-missing")).toHaveText(
				"Every phrase has audio",
			);
			await expect(collectButton(panel)).toBeDisabled();
			await page.bringToFront();
			await expect.poll(async () => (await state(page)).paused).toBe(true);
			expect(Math.abs((await state(page)).ms - origin)).toBeLessThan(300);
		},
		"",
		AUTOPLAY,
	);
});

test("собрать аудио: слово и фраза-карточка получают свои клипы", async () => {
	test.setTimeout(90_000);
	await withExtension(
		BUILD_DIR,
		async (context, id) => {
			const { page } = await openSavedWithClaude(context, id);
			await saveRanAndPeekNext(page);
			await useTone(context);
			const panel = await openEpisodePanel(context, id, "youtube:e2s");
			await expect(panel.getByTestId("collect-missing")).toHaveText(
				"No audio: 2",
			);
			await collectButton(panel).click();
			await page.bringToFront();
			await expect
				.poll(async () => (await readAudio(context)).length, {
					timeout: 60_000,
				})
				.toBe(2);
			const [word] = await readWords(context);
			const peek = (await readPeeks(context)).find(
				(p) => p.cueId !== word?.cueId,
			);
			expect(word?.audioKey).toBeTruthy();
			expect(peek?.audioKey).toBeTruthy();
			expect(word?.audioKey).not.toBe(peek?.audioKey);
			await panel.bringToFront();
			await expect(panel.getByTestId("collect-missing")).toHaveText(
				"Every phrase has audio",
			);

			// «Проиграть» по записанной фразе: играет клип в панели, видео не трогаем.
			await panel.evaluate(() => {
				const w = window as unknown as { __played: string[] };
				w.__played = [];
				HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
					w.__played.push(this.src);
					return Promise.resolve();
				};
			});
			await page.bringToFront();
			const before = (await state(page)).ms;
			await panel.bringToFront();
			// Клип есть только у фразы-карточки: реплика слова играет клип слова.
			await expect(panel.getByTestId("peek-audio")).toHaveCount(1);
			await panel
				.getByTestId("peek-row")
				.filter({ has: panel.getByTestId("peek-audio") })
				.getByTestId("peek-play")
				.click();
			await expect
				.poll(() =>
					panel.evaluate(
						() => (window as unknown as { __played: string[] }).__played,
					),
				)
				.toHaveLength(1);
			const [src] = await panel.evaluate(
				() => (window as unknown as { __played: string[] }).__played,
			);
			expect(src).toMatch(/^blob:/);
			await page.bringToFront();
			expect(Math.abs((await state(page)).ms - before)).toBeLessThan(300);
		},
		"",
		AUTOPLAY,
	);
});

test("собрать аудио без права: подсказка про клавишу, клипов нет", async () => {
	await withExtension(
		BUILD_DIR,
		async (context, id) => {
			const { page } = await openFakeYoutube(context);
			await peekIdiomCue(page, 0);
			const panel = await openEpisodePanel(context, id, "youtube:e2e");
			await expect(collectButton(panel)).toBeEnabled({ timeout: 10_000 });
			await collectButton(panel).click();
			const hint = panel.getByTestId("collect-error");
			// Chrome на macOS отдаёт сочетание значками: ⌃R.
			await expect(hint).toContainText(/Alt\+R|⌃R/);
			await expect(hint).toContainText("on the video page");
			expect(await readAudio(context)).toHaveLength(0);
		},
		"",
		AUTOPLAY,
	);
});

// Импорт из Words (этап 24): слова из .wordspack горят зелёным, как сохранённые.
const KNOWN_ENTRIES = [
	{ term: "run" },
	{ term: "to give up" },
	{ term: "they" },
	{ term: "Tyler", deck: "hear" as const },
	{ term: "Tyler ran away", kind: "phrase" },
	{ term: "laufen", profile: "de" as const },
	{ term: "one two three four five" },
];

test("импорт из Words: изучаемые слова зелёные во всех формах, служебные и «· на слух» — нет", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await importKnownPack(panel, wordsPack(KNOWN_ENTRIES));
		const lemmas = (await readKnown(context)).map((row) => row.lemma);
		expect(lemmas.sort()).toEqual(["give up", "run"]);

		const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
		await peekIdiomCue(page, 0);
		await expect(savedWords(page)).toHaveText(["ran"]);
		await word(page, "ran").hover();
		await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
		// Слово уже в Words: «+» не предлагаем (М4).
		await expect(page.getByTestId("word-known")).toBeVisible();
		await expect(add(page)).toHaveCount(0);
		await expect(added(page)).toHaveCount(0);
		await page.mouse.move(5, 5);
		await page.keyboard.press("Space");
		await peekIdiomCue(page, 1);
		await expect(savedWords(page)).toHaveText(["run"]);
		await expect(word(page, "They")).not.toHaveAttribute("data-saved", /.*/);
		await page.keyboard.press("Space");
		await peekIdiomCue(page, 2);
		await expect(savedWords(page)).toHaveText(["runs", "gave", "up"]);
	});
});

test("импорт из Words: слово из Words — в попапе неактивная ✓, а не «+»", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await importKnownPack(panel, wordsPack([{ term: "run" }]));
		const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
		await peekIdiomCue(page, 1);
		await expect(savedWords(page)).toHaveText(["run"], DICT_LOAD);
		await word(page, "run").hover();
		await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
		await expect(page.getByTestId("word-known")).toBeDisabled();
		await expect(add(page)).toHaveCount(0);
		await expect(added(page)).toHaveCount(0);
	});
});

test("импорт из Words: галочка «Подсветка слов из Words» снята — слово не зелёное, ✓ в попапе остаётся", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await importKnownPack(panel, wordsPack([{ term: "run" }]));
		const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
		await peekIdiomCue(page, 1);
		await expect(savedWords(page)).toHaveText(["run"], DICT_LOAD);

		await panel.getByRole("tab", { name: "Settings" }).click();
		await panel.getByTestId("known-highlight").uncheck();
		await expect(savedWords(page)).toHaveCount(0);
		await word(page, "run").hover();
		await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
		await expect(page.getByTestId("word-known")).toBeDisabled();

		await panel.getByTestId("known-highlight").check();
		await page.mouse.move(5, 5);
		await expect(savedWords(page)).toHaveText(["run"]);
	});
});

test("импорт из Words: «Обновить» заменяет список, открытая вкладка перекрашивается сама", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await importKnownPack(panel, wordsPack([{ term: "run" }]));
		const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
		await peekIdiomCue(page, 1);
		await expect(savedWords(page)).toHaveText(["run"]);

		await importKnownPack(panel, wordsPack([{ term: "every" }]));
		await expect(savedWords(page)).toHaveText(["every"]);
		expect((await readKnown(context)).map((row) => row.lemma)).toEqual([
			"every",
		]);
	});
});

// Мост к Words (этап М3): поддельный посредник из tools/fake-bridge, настоящий Native Messaging.
// Слова приходят из `snapshot.json` посредника; вкладка перечитывает их при возврате.

/** Вкладка «вернулась»: контент-скрипт слушает `visibilitychange` на документе. */
const returnToTab = (page: Page) =>
	page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

test("мост к Words: слова горят без файла, новое слово — после возврата на вкладку, тот же changedAt — без snapshot", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id, bridge) => {
			const panel = await context.newPage();
			await panel.goto(`chrome-extension://${id}/sidepanel.html`);
			await panel.getByRole("tab", { name: "Settings" }).click();
			await expect(panel.getByTestId("known-status")).toContainText(
				"Connected",
				{ timeout: 30_000 },
			);

			const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
			await peekIdiomCue(page, 1);
			await expect(savedWords(page)).toHaveText(["run"], DICT_LOAD);
			const snapshots = () =>
				bridge.log().filter((l) => l.op === "snapshot").length;
			expect(snapshots()).toBe(1);

			// Тот же changedAt: возвращаемся на вкладку, hello идёт, snapshot — нет.
			const hellos = () => bridge.log().filter((l) => l.op === "hello").length;
			const before = hellos();
			await returnToTab(page);
			await expect.poll(hellos).toBeGreaterThan(before);
			expect(snapshots()).toBe(1);

			// В Words появилось другое слово.
			writeFileSync(
				join(bridge.dataDir, "snapshot.json"),
				JSON.stringify(bridgeSnapshot(["every"], "2026-11-04T11:00:00Z")),
			);
			await returnToTab(page);
			await expect(savedWords(page)).toHaveText(["every"], DICT_LOAD);
			expect((await readKnown(context)).map((row) => row.lemma)).toEqual([
				"every",
			]);
			expect(snapshots()).toBe(2);
		},
		{ snapshot: bridgeSnapshot(["run"], "2026-11-04T10:00:00Z") },
	);
});

test("мост к Words: моста нет — «Not connected» и подсказка, как подключить", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id) => {
			const panel = await context.newPage();
			await panel.goto(`chrome-extension://${id}/sidepanel.html`);
			await panel.getByRole("tab", { name: "Settings" }).click();
			await expect(panel.getByTestId("bridge-hint")).toContainText(
				"Connect Browser",
			);
			await expect(panel.getByTestId("known-status")).toHaveText(
				"Not connected",
			);
		},
		{ install: false },
	);
});

test("мост к Words: Words ответил ошибкой — прежний список цел, в панели причина", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id, bridge) => {
			const panel = await context.newPage();
			await panel.goto(`chrome-extension://${id}/sidepanel.html`);
			await panel.getByRole("tab", { name: "Settings" }).click();
			await expect(panel.getByTestId("known-status")).toContainText(
				"Connected",
				{ timeout: 30_000 },
			);
			const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
			await peekIdiomCue(page, 1);
			await expect(savedWords(page)).toHaveText(["run"], DICT_LOAD);

			// Библиотека выросла сверх лимита Chrome: ответ больше 1 МБ.
			writeFileSync(
				join(bridge.dataDir, "snapshot.json"),
				JSON.stringify({
					...syntheticSnapshot(15_000),
					changedAt: "2026-11-04T12:00:00Z",
				}),
			);
			await returnToTab(page);
			await expect(panel.getByTestId("bridge-error")).toBeVisible({
				timeout: 30_000,
			});
			expect((await readKnown(context)).map((row) => row.lemma)).toEqual([
				"run",
			]);
			await expect(savedWords(page)).toHaveText(["run"]);
		},
		{ snapshot: bridgeSnapshot(["run"], "2026-11-04T10:00:00Z") },
	);
});

test("мост к Words: удалил все слова в Words — подсветка гаснет", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, _id, bridge) => {
			const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
			await peekIdiomCue(page, 1);
			await expect(savedWords(page)).toHaveText(["run"], DICT_LOAD);
			writeFileSync(
				join(bridge.dataDir, "snapshot.json"),
				JSON.stringify(bridgeSnapshot([], "2026-11-04T11:00:00Z")),
			);
			await returnToTab(page);
			await expect(savedWords(page)).toHaveCount(0);
			expect(await readKnown(context)).toEqual([]);
		},
		{ snapshot: bridgeSnapshot(["run"], "2026-11-04T10:00:00Z") },
	);
});

test("М8: snapshot страницами — слово со второй страницы горит; выученное в Words не горит, но «+» нет", async () => {
	const snapshot = bridgeSnapshot(["every", "run"], "2026-11-04T10:00:00Z");
	const [every, run] = snapshot.entries;
	Object.assign(every ?? {}, { stage: "known" });
	Object.assign(run ?? {}, { stage: "learning" });
	await withBridge(
		BUILD_DIR,
		async (context, _id, bridge) => {
			const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
			await peekIdiomCue(page, 1);
			// «run» — на второй странице: без обхода по `next` его бы не было.
			await expect(savedWords(page)).toHaveText(["run"], DICT_LOAD);
			expect(
				bridge.log().filter((l) => l.op === "snapshot").length,
			).toBeGreaterThanOrEqual(2);
			const known = await readKnown(context);
			expect(
				known
					.map((row) => [row.lemma, row.mature ?? false])
					.sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
			).toEqual([
				["every", true],
				["run", false],
			]);
			// Выученное не горит, но оно в Words: в попапе неактивная ✓, а не «+».
			await word(page, "every").hover();
			await expect(popup(page)).toHaveAttribute(
				"data-state",
				"words",
				DICT_LOAD,
			);
			await expect(page.getByTestId("word-known")).toBeDisabled();
		},
		{ snapshot, pageSize: 1 },
	);
});

// Запись в Words (этап М4): «+» кладёт пакет из одного слова в `Inbox` поддельного посредника, ✓ —
// команду `.wordsremove` за ним; нет связи — очередь ждёт.
const packOf = (dataDir: string, name: string) => {
	const files = unzipSync(
		new Uint8Array(readFileSync(join(dataDir, "Inbox", name))),
	);
	return JSON.parse(new TextDecoder().decode(files["words.json"])) as {
		decks: { id: string; name: string; parentID?: string }[];
		entries: { term: string; deckID: string }[];
	};
};
const e2sDeck = async (context: BrowserContext) =>
	deckFullName((await readDb(context, "videos", "youtube:e2s")) as never);
const hello = (bridge: { log(): { op: string }[] }) =>
	bridge.log().filter((l) => l.op === "hello").length;

test("запись в Words: «+» — слово сразу в Inbox, «в Words» в панели", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id, bridge) => {
			const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
			await peekIdiomCue(page, 0);
			await saveWord(page, "ran");
			await expect
				.poll(() => inboxFiles(bridge.dataDir), { timeout: 30_000 })
				.toHaveLength(1);
			const [name] = inboxFiles(bridge.dataDir);
			expect(name).toMatch(/^\d{13}-[0-9a-f-]{36}\.wordspack$/);
			const pack = packOf(bridge.dataDir, name ?? "");
			const [row] = await readWords(context);
			expect(pack.entries.map((e) => e.term)).toEqual([row?.term]);
			const deck = await e2sDeck(context);
			const wordsDeck = pack.decks.find(
				(d) => d.name === deck.split(" › ").pop(),
			);
			expect(wordsDeck).toBeTruthy();
			await expect
				.poll(async () => (await readWords(context))[0])
				.toMatchObject({ sentDeck: deck, sentTerm: row?.term });
			expect((await readWords(context))[0]?.exportedAt).toBeGreaterThan(0);

			const panel = await openEpisodePanel(context, id, "youtube:e2s");
			await expect(panel.getByTestId("word-status")).toHaveText("in Words");
		},
		{ snapshot: bridgeSnapshot([], "2026-11-04T10:00:00Z") },
	);
});

test("запись в Words: ✓ — слово убирается, команда remove идёт после пакета", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, _id, bridge) => {
			const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
			await peekIdiomCue(page, 0);
			await saveWord(page, "ran");
			await expect
				.poll(() => inboxFiles(bridge.dataDir), { timeout: 30_000 })
				.toHaveLength(1);
			const [row] = await readWords(context);
			await added(page).click();
			await expect
				.poll(() => inboxFiles(bridge.dataDir), { timeout: 30_000 })
				.toHaveLength(2);
			const [first, second] = inboxFiles(bridge.dataDir);
			expect(first).toMatch(/\.wordspack$/);
			expect(second).toMatch(/\.wordsremove$/);
			const body = JSON.parse(
				readFileSync(join(bridge.dataDir, "Inbox", second ?? ""), "utf8"),
			);
			expect(body).toEqual({
				v: 1,
				items: [
					{
						learningCode: "en",
						nativeCode: "ru",
						deck: await e2sDeck(context),
						term: row?.term,
					},
				],
			});
			expect(await readWords(context)).toEqual([]);
		},
		{ snapshot: bridgeSnapshot([], "2026-11-04T10:00:00Z") },
	);
});

test("запись в Words: моста нет — слово ждёт, мост появился — ушло", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, _id, bridge) => {
			const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
			await peekIdiomCue(page, 0);
			await saveWord(page, "ran");
			// Попытка была и не удалась: в слове нет следов отправки, Inbox пуст.
			await page.waitForTimeout(1500);
			expect(inboxFiles(bridge.dataDir)).toEqual([]);
			expect((await readWords(context))[0]?.sentDeck).toBeUndefined();

			bridge.install();
			await returnToTab(page);
			await expect
				.poll(() => inboxFiles(bridge.dataDir), { timeout: 30_000 })
				.toHaveLength(1);
		},
		{ install: false, snapshot: bridgeSnapshot([], "2026-11-04T10:00:00Z") },
	);
});

test("запись в Words: добавил и отменил, пока моста нет — в Words ничего", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, _id, bridge) => {
			const { page } = await openFakeYoutube(context, true, SAVED_VIDEO);
			await peekIdiomCue(page, 0);
			await saveWord(page, "ran");
			await added(page).click();
			await expect.poll(async () => (await readWords(context)).length).toBe(0);

			bridge.install();
			const before = hello(bridge);
			await returnToTab(page);
			await expect.poll(() => hello(bridge)).toBeGreaterThan(before);
			await page.waitForTimeout(1500);
			expect(inboxFiles(bridge.dataDir)).toEqual([]);
		},
		{ install: false, snapshot: bridgeSnapshot([], "2026-11-04T10:00:00Z") },
	);
});

// Пакет сбора (М4b): «Собрать аудио» кладёт в Inbox второй пакет — клип слова и фраза-карточка.
const e2sHearDeck = async (context: BrowserContext) =>
	deckFullName((await readDb(context, "videos", "youtube:e2s")) as never, true);

test("запись в Words: «Собрать аудио» — второй пакет с клипом слова и фразой, фраза «в Words»", async () => {
	test.setTimeout(90_000);
	await withBridge(
		BUILD_DIR,
		async (context, id, bridge) => {
			const { page } = await openSavedWithClaude(context, id);
			await saveRanAndPeekNext(page);
			await expect
				.poll(() => inboxFiles(bridge.dataDir), { timeout: 30_000 })
				.toHaveLength(1);
			await useTone(context);
			const panel = await openEpisodePanel(context, id, "youtube:e2s");
			await collectButton(panel).click();
			await page.bringToFront();
			await expect
				.poll(async () => (await readAudio(context)).length, {
					timeout: 60_000,
				})
				.toBe(2);
			await expect
				.poll(() => inboxFiles(bridge.dataDir), { timeout: 30_000 })
				.toHaveLength(2);
			const names = inboxFiles(bridge.dataDir);
			expect(names.every((name) => name.endsWith(".wordspack"))).toBe(true);
			const { manifest, files } = packEntries(bridge.dataDir, names[1] ?? "");
			const [word] = await readWords(context);
			const wordEntry = manifest.entries.find((e) => e.kind !== "phrase");
			const phraseEntry = manifest.entries.find((e) => e.kind === "phrase");
			expect(wordEntry?.term).toBe(word?.sentTerm);
			expect(wordEntry?.exampleAudio?.file).toMatch(/^Media\//);
			expect(phraseEntry?.audio?.file).toMatch(/^Media\//);
			const hearDeck = await e2sHearDeck(context);
			expect(manifest.decks.map((d) => d.name)).toContain(
				hearDeck.split(" › ").pop(),
			);
			const sizes = (await readAudio(context))
				.map((clip) => clip.bytes.byteLength)
				.sort();
			expect(
				[wordEntry?.exampleAudio?.file, phraseEntry?.audio?.file]
					.map((file) => files[file ?? ""]?.length)
					.sort(),
			).toEqual(sizes);

			const phrase = (await readPeeks(context)).find(
				(p) => p.cueId !== word?.cueId,
			);
			await expect
				.poll(async () =>
					(await readPeeks(context)).find((p) => p.cueId !== word?.cueId),
				)
				.toMatchObject({ sentDeck: hearDeck });
			expect(phrase).toBeTruthy();
			await panel.bringToFront();
			await expect(panel.getByTestId("peek-status")).toHaveText("in Words");
		},
		{
			snapshot: bridgeSnapshot([], "2026-11-04T10:00:00Z"),
			args: AUTOPLAY,
		},
	);
});

test("запись в Words: моста нет — пакет сбора ждёт за словом, мост появился — оба ушли по порядку", async () => {
	test.setTimeout(90_000);
	await withBridge(
		BUILD_DIR,
		async (context, id, bridge) => {
			const { page } = await openSavedWithClaude(context, id);
			await saveRanAndPeekNext(page);
			await useTone(context);
			const panel = await openEpisodePanel(context, id, "youtube:e2s");
			await collectButton(panel).click();
			await page.bringToFront();
			await expect
				.poll(async () => (await readAudio(context)).length, {
					timeout: 60_000,
				})
				.toBe(2);
			expect(inboxFiles(bridge.dataDir)).toEqual([]);

			bridge.install();
			await returnToTab(page);
			await expect
				.poll(() => inboxFiles(bridge.dataDir), { timeout: 30_000 })
				.toHaveLength(2);
			const [first, second] = inboxFiles(bridge.dataDir);
			const a = packEntries(bridge.dataDir, first ?? "").manifest.entries;
			const b = packEntries(bridge.dataDir, second ?? "").manifest.entries;
			expect(a).toHaveLength(1);
			expect(a[0]?.exampleAudio).toBeUndefined();
			expect(b.some((e) => e.exampleAudio)).toBe(true);
			expect(b.some((e) => e.kind === "phrase")).toBe(true);
		},
		{
			install: false,
			snapshot: bridgeSnapshot([], "2026-11-04T10:00:00Z"),
			args: AUTOPLAY,
		},
	);
});

// Этап 26: реклама и сбои YouTube.
const setAd = (page: Page, on: boolean) =>
	page.evaluate(
		(v) => (window as unknown as { __ad(on: boolean): void }).__ad(v),
		on,
	);

test("реклама посреди видео: ← сайту, оверлея нет; после рекламы ← работает", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context);
		await setAd(page, true);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("реклама: навигация выключена");
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
		await setTime(page, 8000);
		await page.keyboard.press("ArrowLeft");
		await expect.poll(async () => (await state(page)).ms).toBeLessThan(3100);
		await expect(cueText(page)).toHaveCount(0);
		expect(await siteKeys(page)).toContain("ArrowLeft");

		await setAd(page, false);
		await expect.poll(() => logs.join("\n")).toContain("реклама кончилась");
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.play());
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 1);
	});
});

test("реклама в «всегда»: фраза пропадает на время рекламы и возвращается", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		await setPower(page, true, "always");
		await setTime(page, 4500);
		await expect(cueText(page)).toHaveText("Second line.");
		await setAd(page, true);
		await expect(cueText(page)).toHaveCount(0);
		await setTime(page, 7500);
		await page.waitForTimeout(500);
		await expect(cueText(page)).toHaveCount(0);
		await setAd(page, false);
		await expect(cueText(page)).toHaveText("Third line.");
	});
});

test("pre-roll: субтитры грузятся после рекламы, json3 до неё не запрашивается", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const json3: string[] = [];
		context.on("request", (r) => {
			if (r.url().includes("fmt=json3")) json3.push(r.url());
		});
		const { page, logs } = await openFakeYoutube(context, false, {
			id: "e2e",
			ready: "",
			query: "&ad=1",
		});
		await setPower(page, true);
		await page.waitForTimeout(2000);
		expect(json3).toHaveLength(0);
		expect(logs.join("\n")).not.toContain("5 фраз для e2e");
		await setAd(page, false);
		await expect.poll(() => logs.join("\n")).toContain("5 фраз для e2e");
		expect(json3).toHaveLength(1);
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.play());
		await page.mouse.click(5, 715);
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
	});
});

test("сбой pot: json3 пуст — субтитры из транскрипта, ← работает, кэш без повторов", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs, transcriptCalls } = await openFakeYoutube(
			context,
			true,
			{ id: "e2pot", ready: "5 фраз для e2pot" },
		);
		expect(logs.join("\n")).toContain("субтитры из транскрипта");
		expect(transcriptCalls).toHaveLength(1);
		expect(transcriptCalls[0]).toMatchObject({
			params: "e2e-params-e2pot",
			context: { client: { clientVersion: "2.20261105.00.00" } },
		});
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 1);
		await expect
			.poll(async () => {
				const track = await readDb(context, "tracks", "youtube:e2pot:en.human");
				return (track?.cues as unknown[] | undefined)?.length;
			})
			.toBe(5);
		logs.length = 0;
		await page.reload();
		await expect.poll(() => logs.join("\n")).toContain("5 фраз для e2pot");
		expect(transcriptCalls).toHaveLength(1);
	});
});

test("сбой pot после SPA-перехода: транскрипт по данным навигации", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs, transcriptCalls } = await openFakeYoutube(context);
		await page.evaluate(() =>
			(window as unknown as { __navigate(id: string): void }).__navigate(
				"e2pot",
			),
		);
		await expect.poll(() => logs.join("\n")).toContain("5 фраз для e2pot");
		expect(transcriptCalls).toHaveLength(1);
	});
});

test("сбой pot и транскрипта: в плеере «субтитры недоступны, обновите расширение»", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true, {
			id: "e2dead",
			ready: "нет подходящих субтитров для e2dead",
		});
		await expect(
			page.locator("#words-ex-controls").getByTestId("flash"),
		).toHaveText("Words EX: subtitles unavailable, update the extension");
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
		await setTime(page, 8000);
		await page.keyboard.press("ArrowLeft");
		await expect.poll(async () => (await state(page)).ms).toBeLessThan(3100);
		expect(await siteKeys(page)).toContain("ArrowLeft");
	});
});

test("Я10a Н4: pot пришёл позже ожидания — дорожка грузится заново, «недоступны» сменяют субтитры", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context, true, {
			id: "e2late",
			ready: "youtube.main",
		});
		// Pot ждали 5 с, json3 без него пуст, транскрипт не дали: «недоступны».
		await expect
			.poll(() => logs.join("\n"), { timeout: 10_000 })
			.toContain("нет подходящих субтитров для e2late");
		// Плеер прислал свой запрос с pot через 6,5 с: прежде на этом всё и кончалось.
		await expect
			.poll(() => logs.join("\n"), { timeout: 10_000 })
			.toContain("pot пришёл позже — грузим дорожку заново");
		await expect
			.poll(() => logs.join("\n"), { timeout: 10_000 })
			.toContain("5 фраз для e2late");
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
		await setTime(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
	});
});

test("нет английской дорожки: «субтитров нет», транскрипт не запрашивается", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, transcriptCalls } = await openFakeYoutube(context, true, {
			id: "e2none",
			ready: "нет подходящих субтитров для e2none",
		});
		await expect(
			page.locator("#words-ex-controls").getByTestId("flash"),
		).toHaveText("Words EX: no subtitles");
		expect(transcriptCalls).toHaveLength(0);
		// Включено, но своей дорожки нет — родные субтитры сайта видны (этап 27).
		expect(await isOn(page)).toBe("true");
		await expect(nativeCaptions(page)).toBeVisible();
	});
});

test("своя дорожка есть — родные субтитры спрятаны, пока включено", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true);
		await expect(nativeCaptions(page)).toBeHidden();
	});
});

// Редактор субтитров (этап 27f): перетаскивание, двойной клик — на место, ПКМ — меню оформления.
async function readStyle(context: BrowserContext) {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	return worker.evaluate(async () => {
		const { chrome } = globalThis as unknown as {
			chrome: {
				storage: {
					local: { get(k: string): Promise<Record<string, unknown>> };
				};
			};
		};
		return (await chrome.storage.local.get("words-ex:subtitle-style"))[
			"words-ex:subtitle-style"
		] as
			| {
					place?: { x: number; y: number };
					cue: { size: number; font: string; color: string };
					ru: { size: number; font: string; color: string };
					plate: string;
					box?: { w?: number; h?: number };
			  }
			| undefined;
	});
}

async function alwaysPaused(page: Page, logs: string[]) {
	await setPower(page, true, "always");
	await expect.poll(() => logs.join("\n")).toContain(WORDS_VIDEO.ready);
	await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
	await setTime(page, 1500);
	await expect(cueText(page)).toHaveText("Tyler ran away.");
	await expect(ruText(page)).toBeVisible();
}

const cueBox = async (page: Page) => {
	const box = await page.getByTestId("cue").boundingBox();
	if (!box) throw new Error("нет плашки");
	return box;
};

test("редактор субтитров: перевод тащится сразу, место общее и после перезагрузки; двойной клик — на место", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context, false, WORDS_VIDEO);
		await alwaysPaused(page, logs);
		const before = await cueBox(page);
		const ru = await ruText(page).boundingBox();
		if (!ru) throw new Error("нет перевода");
		await page.mouse.move(ru.x + ru.width / 2, ru.y + ru.height / 2);
		await page.mouse.down();
		await page.mouse.move(ru.x + ru.width / 2 - 150, ru.y - 60, {
			steps: 8,
		});
		await page.mouse.up();
		const moved = await cueBox(page);
		expect(moved.x).toBeLessThan(before.x - 120);
		expect(moved.y).toBeLessThan(before.y - 45);
		// Видео по клику не пошло: нажатие до плеера не дошло.
		expect((await state(page)).paused).toBe(true);
		await expect
			.poll(async () => (await readStyle(context))?.place?.y ?? 0)
			.toBeGreaterThan(0.2);

		await page.reload();
		await alwaysPaused(page, logs);
		const again = await cueBox(page);
		expect(Math.abs(again.x - moved.x)).toBeLessThan(4);
		expect(Math.abs(again.y - moved.y)).toBeLessThan(4);

		await ruText(page).dblclick();
		await expect
			.poll(async () => (await readStyle(context))?.place)
			.toBeUndefined();
		await expect
			.poll(async () => Math.abs((await cueBox(page)).y - before.y))
			.toBeLessThan(4);
	});
});

test("редактор субтитров: реплику тащат после удержания на слове, быстрая протяжка — выделение", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context, false, WORDS_VIDEO);
		await alwaysPaused(page, logs);
		const before = await cueBox(page);
		const ran = await word(page, "ran").boundingBox();
		if (!ran) throw new Error("нет слова");
		await page.mouse.move(ran.x + ran.width / 2, ran.y + ran.height / 2);
		await page.mouse.down();
		await page.waitForTimeout(450);
		await page.mouse.move(ran.x + ran.width / 2 + 120, ran.y - 100, {
			steps: 8,
		});
		await page.mouse.up();
		const moved = await cueBox(page);
		expect(moved.x).toBeGreaterThan(before.x + 90);
		expect(moved.y).toBeLessThan(before.y - 70);
		await expect(page.getByTestId("explanation")).toHaveCount(0);
		await expect(litWords(page)).toHaveCount(0);

		// Быстрая протяжка по словам — по-прежнему выделение, плашка на месте.
		await dragWords(page, "Tyler", "ran");
		await expect(popup(page)).toHaveAttribute("data-phrase", "");
		const still = await cueBox(page);
		expect(Math.abs(still.x - moved.x)).toBeLessThan(2);
	});
});

test("Э37: слово держали и повели вбок — выделение слов, плашка на месте", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context, false, WORDS_VIDEO);
		await alwaysPaused(page, logs);
		const before = await cueBox(page);
		const from = await word(page, "Tyler").boundingBox();
		const to = await word(page, "ran").boundingBox();
		if (!from || !to) throw new Error("нет слова");
		await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
		await page.mouse.down();
		await page.waitForTimeout(900);
		await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
			steps: 10,
		});
		await page.mouse.up();
		await expect(popup(page)).toHaveAttribute("data-phrase", "");
		const after = await cueBox(page);
		expect(Math.abs(after.x - before.x)).toBeLessThan(2);
		expect(Math.abs(after.y - before.y)).toBeLessThan(2);
		expect((await readStyle(context))?.place).toBeUndefined();
	});
});

test("редактор субтитров: ПКМ — меню; размер, шрифт и цвет реплики и перевода, видео стоит, Esc закрывает", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context, false, WORDS_VIDEO);
		await alwaysPaused(page, logs);
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.play());
		await expect.poll(async () => (await state(page)).paused).toBe(false);
		await word(page, "ran").click({ button: "right" });
		const menu = page.getByTestId("style-menu");
		await expect(menu).toBeVisible();
		await expect(page.getByTestId("style-tab-cue")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		// ПКМ по слову — только меню, без объяснения (оно — по ЛКМ).
		await expect(page.getByTestId("explanation")).toHaveCount(0);
		// Меню открыто — видео стоит.
		await expect.poll(async () => (await state(page)).paused).toBe(true);
		const lines = page.locator("#words-ex-overlay .cue");
		const fontSize = () =>
			lines.evaluate((el) => getComputedStyle(el).fontSize);
		expect(await fontSize()).toBe("28px");

		// Размер: ползунок до упора вправо — 64.
		await page.getByTestId("style-size").scrollIntoViewIfNeeded();
		const slider = await page.getByTestId("style-size").boundingBox();
		if (!slider) throw new Error("нет ползунка");
		await page.mouse.click(slider.x + slider.width - 1, slider.y + 9);
		await expect(page.getByTestId("style-size-value")).toHaveText("64");
		await expect.poll(fontSize).toBe("64px");

		await page.getByTestId("style-font").click();
		await page.getByTestId("style-font-serif").click();
		await expect
			.poll(() => lines.evaluate((el) => getComputedStyle(el).fontFamily))
			.toContain("Georgia");

		// Цвет: верх кольца — красный тон.
		await page.getByTestId("hue-ring").scrollIntoViewIfNeeded();
		const ring = await page.getByTestId("hue-ring").boundingBox();
		if (!ring) throw new Error("нет круга");
		await page.mouse.click(ring.x + ring.width / 2, ring.y + 6);
		// Квадрат: правый верхний угол — полная насыщенность и яркость.
		await page.getByTestId("color-sv").scrollIntoViewIfNeeded();
		const sv = await page.getByTestId("color-sv").boundingBox();
		if (!sv) throw new Error("нет квадрата цвета");
		// Круг: полный цвет — край справа вверху (45°), чёрный — низ.
		const at = (x: number, y: number) =>
			page.mouse.click(
				sv.x + (sv.width / 2) * (1 + x),
				sv.y + (sv.height / 2) * (1 + y),
			);
		await at(0.69, -0.69);
		await expect
			.poll(() =>
				page
					.locator("#words-ex-overlay .lines")
					.evaluate((el) => getComputedStyle(el).color),
			)
			.toMatch(/^rgb\(255, [0-9], 0\)$/);

		// Низ квадрата — чёрный текст; фон — чёрный.
		await at(0, 0.97);
		await expect
			.poll(() =>
				page
					.locator("#words-ex-overlay .lines")
					.evaluate((el) => getComputedStyle(el).color),
			)
			.toBe("rgb(0, 0, 0)");
		await page.getByTestId("style-plate-black").click();
		await expect
			.poll(() => lines.evaluate((el) => getComputedStyle(el).backgroundColor))
			.toBe("rgb(0, 0, 0)");
		await page.getByTestId("style-plate-none").click();
		await expect
			.poll(() => lines.evaluate((el) => getComputedStyle(el).backgroundColor))
			.toBe("rgba(0, 0, 0, 0)");
		// Меню — у правого края плеера, текст не закрывает.
		const menuBox = await menu.boundingBox();
		const cueNow = await cueBox(page);
		if (!menuBox) throw new Error("нет меню");
		expect(menuBox.x).toBeGreaterThan(cueNow.x + cueNow.width / 2);

		// Перевод — своя вкладка: размер реплики его не трогает.
		await page.getByTestId("style-tab-ru").click();
		await expect(page.getByTestId("style-size-value")).toHaveText("22");

		await page.keyboard.press("Escape");
		await expect(menu).toHaveCount(0);
		await expect
			.poll(async () => (await readStyle(context))?.cue)
			.toEqual({
				size: 64,
				font: "serif",
				color: "#000000",
			});
		expect((await readStyle(context))?.plate).toBe("none");

		// ПКМ по переводу — сразу его вкладка.
		await ruText(page).click({ button: "right" });
		await expect(page.getByTestId("style-tab-ru")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await page.mouse.click(5, 5);
		await expect(menu).toHaveCount(0);
	});
});

// Этап 33: строки со стрелкой «›» — подпись и значение на одной линии. Скриншоты — в
// `.output/e2e-shots/33/`.
const SHOTS_33 = resolve(".output/e2e-shots/33");

test("Э33: строки со стрелкой — подпись и значение на одной линии", async () => {
	test.setTimeout(90_000);
	await withExtension(BUILD_DIR, async (context, id) => {
		await storeSettings(context, {
			[LEARNING]: ["de", "es", "fr", "it", "pl", "ja", "ko"],
			"words-ex:provider": "custom",
			"words-ex:custom-url": "https://llm.example.test/v1",
		});
		const panel = await context.newPage();
		await panel.setViewportSize({ width: 360, height: 900 });
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await panel.getByRole("tab").nth(1).click();
		// Середины текста строки по высоте: первая — подпись, последняя — стрелка.
		const middles = (row: string) =>
			panel.getByTestId(row).evaluate((el) => {
				const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
				const out: number[] = [];
				while (walker.nextNode()) {
					if (!walker.currentNode.textContent?.trim()) continue;
					const range = document.createRange();
					range.selectNodeContents(walker.currentNode);
					const box = range.getBoundingClientRect();
					out.push(box.top + box.height / 2);
				}
				return out;
			});
		for (const lang of ["en", "qps-plocm"]) {
			await storeSettings(context, { "words-ex:ui-lang": lang });
			await expect(panel.locator("html")).toHaveAttribute(
				"dir",
				lang === "en" ? "ltr" : "rtl",
			);
			for (const colorScheme of ["light", "dark"] as const) {
				await panel.emulateMedia({ colorScheme });
				await panel.screenshot({
					path: `${SHOTS_33}/settings-${lang}-${colorScheme}.png`,
					fullPage: true,
				});
			}
			for (const row of ["language-row", "shortcut-row"]) {
				const [label = 0, ...rest] = await middles(row);
				const arrow = rest.pop() ?? 0;
				expect(rest.length, row).toBeGreaterThan(0);
				for (const value of rest)
					expect(Math.abs(value - label), `${lang} ${row}`).toBeLessThan(0.5);
				expect(Math.abs(arrow - label), `${lang} ${row} ›`).toBeLessThan(1);
			}
		}
	});
});

test("Э33: шрифт «Netflix» — в списке, для реплики и перевода отдельно, переживает перезагрузку", async () => {
	test.setTimeout(90_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context, false, WORDS_VIDEO);
		await alwaysPaused(page, logs);
		const look = (selector: string) =>
			page.locator(`#words-ex-overlay ${selector}`).evaluate((el) => {
				const s = getComputedStyle(el);
				return {
					netflix: s.fontFamily.includes("Helvetica Neue"),
					weight: s.fontWeight,
					size: s.fontSize,
					color: s.color,
				};
			});
		const plate = () =>
			page
				.getByTestId("cue")
				.evaluate((el) => getComputedStyle(el).backgroundColor);
		const cue = { size: "28px", color: "rgb(255, 255, 255)" };
		const ru = { size: "22px", color: "rgb(255, 233, 168)" };
		const dim = await plate();
		expect(await look(".lines")).toEqual({
			...cue,
			netflix: false,
			weight: "500",
		});

		await word(page, "ran").click({ button: "right" });
		const pick = async () => {
			await page.getByTestId("style-font").click();
			await page.getByTestId("style-font-netflix").click();
			await expect(page.getByTestId("style-font")).toContainText("Netflix");
		};
		await pick();
		expect(await look(".lines")).toEqual({
			...cue,
			netflix: true,
			weight: "700",
		});
		// Выбран шрифт реплики: перевод прежний.
		expect(await look(".ru")).toEqual({ ...ru, netflix: false, weight: "500" });
		await page.getByTestId("style-tab-ru").click();
		await pick();
		const both = async () => {
			expect(await look(".lines")).toEqual({
				...cue,
				netflix: true,
				weight: "700",
			});
			expect(await look(".ru")).toEqual({
				...ru,
				netflix: true,
				weight: "700",
			});
			expect(await plate()).toBe(dim);
		};
		await both();
		await page.keyboard.press("Escape");
		await expect
			.poll(async () => {
				const saved = await readStyle(context);
				return [saved?.cue.font, saved?.ru.font];
			})
			.toEqual(["netflix", "netflix"]);

		await page.reload();
		await alwaysPaused(page, logs);
		await expect.poll(async () => (await look(".lines")).weight).toBe("700");
		await both();

		// Кадры для взгляда: светлый и тёмный, фоны «Dim» и «Outline».
		await storeSettings(context, { "words-ex:display": "open" });
		await expect(ruText(page)).toHaveAttribute("data-look", "open");
		for (const [name, back] of [
			["light", "linear-gradient(90deg, #fff, #d8c27a, #fff)"],
			["dark", "#0b0b10"],
		] as const)
			for (const id of ["dim", "outline"]) {
				await page.getByTestId("cue").evaluate((el, b) => {
					const root = el.getRootNode() as ShadowRoot;
					const host = root.host as HTMLElement;
					host.style.background = b;
				}, back);
				await word(page, "ran").click({ button: "right" });
				await page.getByTestId(`style-plate-${id}`).click();
				await page.keyboard.press("Escape");
				await page.mouse.move(5, 5);
				await expect(page.getByTestId("style-menu")).toHaveCount(0);
				await page
					.locator("#words-ex-overlay")
					.screenshot({ path: `${SHOTS_33}/netflix-${name}-${id}.png` });
			}

		// Попап слова живёт в плашке, но жирным не становится.
		await word(page, "ran").hover();
		await expect(popup(page)).toBeVisible(DICT_LOAD);
		expect(
			await popup(page).evaluate((el) => getComputedStyle(el).fontWeight),
		).toBe("500");
	});
});

// Язык (27h): лист «Language» как в Words; значения по-английски — пересказ и ответы по-английски.
async function chooseLanguage(
	context: BrowserContext,
	id: string,
	{ ui, meanings }: { ui?: "en" | "ru"; meanings?: "en" | "ru" },
) {
	const panel = await context.newPage();
	await panel.goto(`chrome-extension://${id}/sidepanel.html`);
	await panel.getByRole("tab", { name: /Settings|Настройки/ }).click();
	await panel.getByTestId("language-row").click();
	await expect(panel.getByTestId("language-learning")).toHaveText(
		/English|Английский/,
	);
	if (ui) {
		await panel.getByTestId("language-ui").click();
		await panel.getByTestId(`language-ui-${ui}`).click();
	}
	if (meanings) {
		await panel.getByTestId("language-meanings").click();
		await panel.getByTestId(`language-meanings-${meanings}`).click();
	}
	await panel.getByTestId("language-done").click();
	await expect(panel.getByTestId("language-sheet")).toHaveCount(0);
	return panel;
}

test("язык: лист «Language» — интерфейс и значения применяются сразу", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await chooseLanguage(context, id, { meanings: "en" });
		await expect(panel.getByTestId("language-row")).toContainText(
			"English → English",
		);
		await waitStored(panel, { "words-ex:meanings": "en" });
		// Интерфейс по-русски — вкладки и лист сразу русские, до «Готово».
		await panel.getByTestId("language-row").click();
		await panel.getByTestId("language-ui").click();
		await panel.getByTestId("language-ui-ru").click();
		await expect(panel.getByTestId("language-done")).toHaveText("Готово");
		await panel.getByTestId("language-done").click();
		await expect(panel.getByRole("tab", { name: "Настройки" })).toBeVisible();
		await expect(panel.getByTestId("language-row")).toContainText(
			"Английский → Английский",
		);
		await waitStored(panel, {
			"words-ex:ui-lang": "ru",
			"words-ex:meanings": "en",
		});
	});
});

test("Я1: изучаемые языки отмечаются и сохраняются", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await panel.getByRole("tab", { name: /Settings|Настройки/ }).click();
		await expect(panel.getByTestId("language-row")).toContainText(
			"English → Russian",
		);
		await panel.getByTestId("language-row").click();
		const sheet = panel.getByTestId("language-sheet");
		const learning = panel.getByTestId("language-learning");
		await expect(learning).toHaveText("English");
		await learning.click();
		const option = (code: string) =>
			panel.getByTestId(`language-learning-${code}`);
		await expect(sheet.getByRole("option")).toHaveCount(31);
		// Единственный — не снимается.
		await expect(option("en")).toHaveAttribute("aria-disabled", "true");
		await option("en").click({ force: true });
		await expect(option("en")).toHaveAttribute("aria-selected", "true");
		// Список с галочками не закрывается от клика.
		await option("de").click();
		await option("es").click();
		await expect(option("en")).not.toHaveAttribute("aria-disabled");
		await expect(learning).toHaveText("English, German, Spanish");
		await waitStored(panel, { "words-ex:learning": ["de", "en", "es"] });
		await option("en").click();
		await option("es").click();
		await expect(option("de")).toHaveAttribute("aria-disabled", "true");
		await option("de").click({ force: true });
		await waitStored(panel, { "words-ex:learning": ["de"] });
		// Клик мимо закрывает список; в «Meanings in» с Я4a-2 — все 31 язык.
		await panel.getByRole("heading", { name: "Language" }).click();
		await expect(sheet.getByRole("option")).toHaveCount(0);
		await panel.getByTestId("language-meanings").click();
		await expect(sheet.getByRole("option")).toHaveCount(31);
		await panel.getByTestId("language-meanings").click();
		await panel.getByTestId("language-done").click();
		await expect(panel.getByTestId("language-row")).toContainText(
			"German → Russian",
		);
		// После перезагрузки — то же; по-русски названия русские.
		await panel.reload();
		await panel.getByRole("tab", { name: /Settings|Настройки/ }).click();
		await expect(panel.getByTestId("language-row")).toContainText(
			"German → Russian",
		);
		await panel.getByTestId("language-row").click();
		await panel.getByTestId("language-ui").click();
		await panel.getByTestId("language-ui-ru").click();
		await expect(panel.getByTestId("language-learning")).toHaveText("Немецкий");
		await panel.getByTestId("language-done").click();
		await expect(panel.getByTestId("language-row")).toContainText(
			"Немецкий → Русский",
		);
	});
});

test("значения по-английски: Claude пересказывает простым английским, кэш свой, объяснение по-английски", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await chooseLanguage(context, id, { meanings: "en" });
		const { api, page } = await openWordsWithClaude(context, id);
		expect(api.systems.some((s) => s.includes("simple English"))).toBe(true);
		expect(api.systems.some((s) => s.includes("into Russian"))).toBe(false);
		const keys = (await readAll(context, "translations")).map(
			(r) => (r as { key: string }).key,
		);
		expect(keys.length).toBeGreaterThan(0);
		for (const key of keys) expect(key).toMatch(/:en$/);
		// Попап: английские определения из словаря.
		await word(page, "away").hover();
		await expect(popup(page).locator(".ru-word").first()).not.toHaveText(
			/[А-Яа-яЁё]/,
		);
	});
});

test("значения по-английски на Chrome: перевода нет, подсказка — нужен ключ Gemini", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await chooseLanguage(context, id, { meanings: "en" });
		const { page } = await openFakeYoutube(context, true);
		await expect
			.poll(() => translatorStatus(page))
			.toBe("Translation: Gemini key needed in Settings");
	});
});

// Конец серии (27j): за 30 с до конца видео — «Save audio to Words?», запись и отправка сами.
test("конец серии: плашка «Save audio to Words?» — Record пишет клипы и показывает итог; один раз", async () => {
	test.setTimeout(90_000);
	await withExtension(
		BUILD_DIR,
		async (context) => {
			const { page } = await openFakeYoutube(context);
			await peekIdiomCue(page, 0);
			await peekIdiomCue(page, 1);
			await useTone(context);
			const prompt = page.getByTestId("audio-prompt");
			// До конца серии — не спрашиваем.
			await page.waitForTimeout(1500);
			await expect(prompt).toHaveCount(0);
			const end = await page
				.locator("video")
				.evaluate((v: HTMLVideoElement) => v.duration * 1000);
			await setTime(page, end - 2000);
			await expect(prompt).toContainText("Save audio for 2 phrases to Words?", {
				timeout: 10_000,
			});
			// Значок свёрнут (Л6c): клик раскрывает вопрос.
			await page.getByTestId("audio-prompt").click();
			await page.getByTestId("audio-prompt-record").click();
			await expect(page.getByTestId("audio-prompt-done")).toHaveText(
				"Audio sent to Words ✓",
				{ timeout: 60_000 },
			);
			expect((await readAudio(context)).length).toBe(2);
			// Второй раз на этом видео не спрашиваем.
			await setTime(page, end - 2500);
			await setTime(page, end - 2000);
			await page.waitForTimeout(7000);
			await expect(prompt).toHaveCount(0);
		},
		"",
		AUTOPLAY,
	);
});

// Dia не передаёт расширению его клавиши (27j): без права на `tabCapture` «Record» просит
// поделиться вкладкой (`getDisplayMedia`), и кольцо пишет звук прямо на странице.
test("конец серии: без права на запись Record пишет звук через «поделиться вкладкой»", async () => {
	test.setTimeout(90_000);
	await withExtension(
		BUILD_DIR,
		async (context) => {
			const { page } = await openFakeYoutube(context);
			await peekIdiomCue(page, 0);
			await peekIdiomCue(page, 1);
			// Звук вкладки: видео двойника немое — тон со страницы.
			await page.evaluate(() => {
				const ctx = new AudioContext();
				const osc = ctx.createOscillator();
				osc.connect(ctx.destination);
				osc.start();
				void ctx.resume();
			});
			const end = await page
				.locator("video")
				.evaluate((v: HTMLVideoElement) => v.duration * 1000);
			await setTime(page, end - 2000);
			await expect(page.getByTestId("audio-prompt")).toContainText(
				"Save audio for 2 phrases to Words?",
				{ timeout: 10_000 },
			);
			// Значок свёрнут (Л6c): клик раскрывает вопрос.
			await page.getByTestId("audio-prompt").click();
			await page.getByTestId("audio-prompt-record").click();
			await expect(page.getByTestId("audio-prompt-done")).toHaveText(
				"Audio sent to Words ✓",
				{ timeout: 60_000 },
			);
			await expect(page.getByTestId("audio-prompt-shortcut")).toHaveCount(0);
			const clips = await readAudio(context);
			expect(clips.length).toBe(2);
		},
		"",
		[...AUTOPLAY, TAB_SHARE],
	);
});

test("конец серии: настройка снята — плашки нет; строка клавиши записи показывает сочетание", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await panel.getByRole("tab", { name: "Settings" }).click();
		await expect(panel.getByTestId("shortcut-value")).toHaveText(/⌃R|Alt\+R/);
		await panel.getByTestId("audio-prompt-setting").uncheck();
		await waitStored(panel, { "words-ex:audio-prompt": false });
		const { page } = await openFakeYoutube(context);
		await peekIdiomCue(page, 0);
		const end = await page
			.locator("video")
			.evaluate((v: HTMLVideoElement) => v.duration * 1000);
		await setTime(page, end - 2000);
		await expect(page.getByTestId("audio-prompt")).toHaveCount(0);
	});
});

// Просьба оценить (этап 37c): 10 разных видео с готовым переводом, звёздочка — когда видео кончилось.
const RATE = "words-ex:rate";
const others = (n: number) =>
	Array.from({ length: n }, (_, i) => `youtube:other${i}`);
const rateStored = async (panel: Page) =>
	(await panel.evaluate((key) => {
		const { chrome } = globalThis as unknown as {
			chrome: {
				storage: {
					local: { get(k: string): Promise<Record<string, unknown>> };
				};
			};
		};
		return chrome.storage.local.get(key).then((all) => all[key]);
	}, RATE)) as { videos: string[]; next: number; done: boolean } | undefined;
const toTheEnd = (page: Page) =>
	page.locator("video").evaluate((v: HTMLVideoElement) => {
		v.currentTime = v.duration;
	});

test("Э37c: девятое видео молчит, десятое — звёздочка в конце; «Later» и «Rate» помнятся", async () => {
	test.setTimeout(150_000);
	await withExtension(BUILD_DIR, async (context, id) => {
		// Страницу магазина Chrome подменить не даёт, а в сеть тесты не ходят: ловим само открытие.
		const worker = context.serviceWorkers()[0];
		if (!worker) throw new Error("нет фона");
		await worker.evaluate(() => {
			const g = globalThis as unknown as {
				chrome: { tabs: { create(o: { url: string }): Promise<object> } };
				opened: string[];
			};
			g.opened = [];
			g.chrome.tabs.create = async ({ url }) => {
				g.opened.push(url);
				return {};
			};
		});
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await storeSettings(context, {
			[RATE]: { videos: others(8), next: 10, shown: 0, done: false },
		});
		const count = async () => (await rateStored(panel))?.videos.length;

		// Девятое: перевод готов, видео кончилось — тишина.
		const nine = (await openFakeYoutube(context)).page;
		await expect.poll(count).toBe(9);
		await toTheEnd(nine);
		await nine.waitForTimeout(3000);
		await expect(nine.getByTestId("rate-prompt")).toHaveCount(0);
		// То же видео ещё раз — не десятое.
		await nine.reload();
		await expect(nine.locator("#words-ex-button")).toBeVisible();
		await nine.waitForTimeout(3000);
		expect(await count()).toBe(9);
		await nine.close();

		// Десятое: пока видео идёт — ничего, кончилось — звёздочка, свёрнутая.
		const ten = (await openFakeYoutube(context, true, WORDS_VIDEO)).page;
		await expect.poll(count).toBe(10);
		await ten.waitForTimeout(2500);
		const star = ten.getByTestId("rate-prompt");
		await expect(star).toHaveCount(0);
		await toTheEnd(ten);
		await expect(star).toBeVisible();
		await expect(star).toHaveAttribute("data-open", "false");
		await star.hover();
		await expect(star).toHaveAttribute("data-open", "true");
		await expect(star).toContainText(
			"10 videos with Words EX so far. Rate the extension?",
		);
		await ten.waitForTimeout(400);
		await ten.screenshot({ path: `${SHOTS}/rate-en.png` });
		await ten.getByTestId("rate-later").click();
		await expect(star).toHaveCount(0);
		await expect
			.poll(() => rateStored(panel))
			.toMatchObject({ next: 20, done: false });
		await ten.reload();
		await expect(ten.locator("#words-ex-button")).toBeVisible();
		await toTheEnd(ten);
		await ten.waitForTimeout(3000);
		await expect(star).toHaveCount(0);

		// Ещё через десять — снова; «Rate» открывает отзывы и больше не спрашивает.
		await storeSettings(context, {
			[RATE]: { videos: others(20), next: 20, shown: 0, done: false },
		});
		await toTheEnd(ten);
		await expect(star).toBeVisible();
		await star.hover();
		await ten.getByTestId("rate-yes").click();
		await expect
			.poll(() =>
				worker.evaluate(
					() => (globalThis as unknown as { opened: string[] }).opened,
				),
			)
			.toEqual([`https://chromewebstore.google.com/detail/${id}/reviews`]);
		await expect
			.poll(() => rateStored(panel))
			.toMatchObject({ videos: [], done: true });
	});
});

for (const lang of ["de", "ar"] as const) {
	test(`Э37c: вопрос на ${lang} влезает и в узкий плеер, английских строк нет`, async () => {
		await withExtension(BUILD_DIR, async (context) => {
			await storeSettings(context, {
				"words-ex:ui-lang": lang,
				[RATE]: { videos: others(12), next: 10, shown: 0, done: false },
			});
			const { page } = await openFakeYoutube(context);
			await toTheEnd(page);
			const star = page.getByTestId("rate-prompt");
			await expect(star).toBeVisible();
			const english = untranslatedEnglish(lang);
			for (const width of [1280, 560]) {
				await page.setViewportSize({ width, height: 700 });
				await page.mouse.move(5, 5);
				await expect(star).toHaveAttribute("data-open", "false");
				await star.hover();
				await expect(star).toHaveAttribute("data-open", "true");
				await page.waitForTimeout(500);
				await page.screenshot({ path: `${SHOTS}/rate-${lang}-${width}.png` });
				expect(
					await englishLeaks(page, ["#words-ex-controls"], english, []),
				).toEqual([]);
				const player = await page.locator("#movie_player").boundingBox();
				for (const name of ["rate-yes", "rate-later", "rate-never"]) {
					const box = await page.getByTestId(name).boundingBox();
					if (!box || !player) throw new Error(`нет ${name} или плеера`);
					expect(box.x).toBeGreaterThanOrEqual(player.x);
					expect(box.x + box.width).toBeLessThanOrEqual(
						player.x + player.width,
					);
				}
			}
		});
	});
}

// Размер плашки (27j): края — ширина симметрично, верх и низ — высота отдельно; направляющие.
test("редактор субтитров: края плашки — ширина в обе стороны, высота вверх и вниз; центр прилипает; двойной клик сбрасывает", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context, false, WORDS_VIDEO);
		await alwaysPaused(page, logs);
		const before = await cueBox(page);
		const center = before.x + before.width / 2;
		const drag = async (edge: string, dx: number, dy: number) => {
			const box = await page.getByTestId(`cue-edge-${edge}`).boundingBox();
			if (!box) throw new Error(`нет края ${edge}`);
			const x = box.x + box.width / 2;
			const y = box.y + box.height / 2;
			await page.mouse.move(x, y);
			await page.mouse.down();
			await page.mouse.move(x + dx, y + dy, { steps: 6 });
			await page.mouse.up();
		};

		await drag("r", 60, 0);
		const wide = await cueBox(page);
		expect(wide.width).toBeGreaterThan(before.width + 100);
		expect(Math.abs(wide.x + wide.width / 2 - center)).toBeLessThan(3);

		await drag("t", 0, -12);
		const tall = await cueBox(page);
		expect(tall.height).toBeGreaterThan(wide.height + 8);
		expect(
			Math.abs(tall.y + tall.height - (wide.y + wide.height)),
		).toBeLessThan(3);

		// Внизу плашка стоит над панелью плеера — ниже некуда: сначала поднимаем её.
		const ru = await ruText(page).boundingBox();
		if (!ru) throw new Error("нет перевода");
		await page.mouse.move(ru.x + 10, ru.y + ru.height / 2);
		await page.mouse.down();
		await page.mouse.move(ru.x + 10, ru.y + ru.height / 2 - 30, { steps: 5 });
		await page.mouse.up();
		const raised = await cueBox(page);
		await drag("b", 0, 8);
		const lower = await cueBox(page);
		expect(Math.abs(lower.y - raised.y)).toBeLessThan(3);
		expect(lower.height).toBeGreaterThan(raised.height + 4);
		await expect
			.poll(async () => (await readStyle(context))?.box?.w ?? 0)
			.toBeGreaterThan(0.2);

		// Двойной клик — место и размер по умолчанию.
		await ruText(page).dblclick();
		await expect
			.poll(async () => (await readStyle(context))?.box)
			.toBeUndefined();
		await expect
			.poll(async () => Math.abs((await cueBox(page)).width - before.width))
			.toBeLessThan(3);
	});
});

test("редактор субтитров: невидимая направляющая — центр плашки прилипает к середине плеера", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context, false, WORDS_VIDEO);
		await alwaysPaused(page, logs);
		const ru = await ruText(page).boundingBox();
		if (!ru) throw new Error("нет перевода");
		const x = ru.x + ru.width / 2;
		const y = ru.y + ru.height / 2;
		await page.mouse.move(x, y);
		await page.mouse.down();
		// Вбок на 60, потом назад почти к центру: в 5 px — прилипает.
		await page.mouse.move(x + 60, y - 10, { steps: 5 });
		await page.mouse.move(x + 5, y - 10, { steps: 5 });
		await page.mouse.up();
		await expect
			.poll(async () => (await readStyle(context))?.place?.x)
			.toBe(0.5);
	});
});

test("редактор субтитров: ширина и высота ползунками в меню ПКМ", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeYoutube(context, false, WORDS_VIDEO);
		await alwaysPaused(page, logs);
		await ruText(page).click({ button: "right" });
		await expect(page.getByTestId("style-width-value")).toHaveText("Auto");
		const slider = page.getByTestId("style-width");
		await slider.scrollIntoViewIfNeeded();
		const box = await slider.boundingBox();
		if (!box) throw new Error("нет ползунка");
		await page.mouse.click(box.x + box.width - 1, box.y + 10);
		await expect(page.getByTestId("style-width-value")).toHaveText("100%");
		await expect.poll(async () => (await readStyle(context))?.box?.w).toBe(1);
	});
});

// Этап 36: субтитры не выше двух строк. Настоящие автосубтитры (7:41) сжаты по времени в 25 раз:
// ролик двойника — 20 с. Размер и шрифт — как на скриншоте пользователя, плеер — как его окно.
const FAST = 25;
function realAsr() {
	const track = JSON.parse(String(fixture("json3-asr.json"))) as {
		events: {
			tStartMs?: number;
			dDurationMs?: number;
			segs?: { tOffsetMs?: number }[];
		}[];
	};
	for (const event of track.events) {
		if (event.tStartMs) event.tStartMs /= FAST;
		if (event.dDurationMs) event.dDurationMs /= FAST;
		for (const seg of event.segs ?? [])
			if (seg.tOffsetMs) seg.tOffsetMs /= FAST;
	}
	return JSON.stringify(track);
}
const TWO_LINES =
	"I never thought I would see you standing\nin front of this house again, my friend.";
const twoLines = () =>
	JSON.stringify({
		wireMagic: "pb3",
		events: [
			{ tStartMs: 1000, dDurationMs: 4000, segs: [{ utf8: TWO_LINES }] },
			{ tStartMs: 6000, dDurationMs: 4000, segs: [{ utf8: "Come in." }] },
			{ tStartMs: 11000, dDurationMs: 4000, segs: [{ utf8: "Yes.\nNo." }] },
		],
	});
const REAL_PHRASES = segmentWords(parseAsrJson3(JSON.parse(realAsr())));
const LINES = {
	id: "e2lines",
	ready: `${REAL_PHRASES.length} фраз для e2lines (youtube:e2lines:en.asr)`,
};
const BIG = {
	cue: { size: 42, font: "netflix", color: "#ffffff" },
	ru: { size: 30, font: "netflix", color: "#ffe9a8" },
	plate: "dim",
};

/** Плеер размером `w × h` px, крупные субтитры, «всегда», видео стоит. */
async function openBig(
	context: BrowserContext,
	video: { id: string; ready: string },
	style: Record<string, unknown> = {},
) {
	await storeSettings(context, {
		"words-ex:subtitle-style": { ...BIG, ...style },
	});
	const { page, logs } = await openFakeYoutube(context, false, video);
	await page.setViewportSize({ width: 1400, height: 900 });
	await playerSize(page, 1360, 723);
	await setPower(page, true, "always");
	await expect.poll(() => logs.join("\n")).toContain(video.ready);
	await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
	return { page, logs };
}
const playerSize = (page: Page, w: number, h: number) =>
	page.evaluate(
		([width, height]) => {
			const player = document.getElementById("movie_player");
			if (player) player.style.cssText = `width:${width}px;height:${height}px`;
		},
		[w, h],
	);

/** Плашка глазами: строки реплики и перевода (ширина каждой), сама плашка и плеер, px. */
const plateLook = (page: Page) =>
	page.evaluate(() => {
		const root = document.querySelector("#words-ex-overlay")?.shadowRoot;
		const cue = root?.querySelector(".cue");
		const lines = root?.querySelector(".lines");
		if (!cue || !lines) throw new Error("нет плашки");
		// Меряем сами буквы: блок строки всегда во всю плашку, а пробел в конце строки не виден.
		const rowsOf = (block: Element | null | undefined) => {
			const rows: { left: number; right: number }[] = [];
			if (!block) return [];
			const height = Number.parseFloat(getComputedStyle(block).lineHeight);
			const top = block.getBoundingClientRect().top;
			const range = document.createRange();
			const texts = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
			while (texts.nextNode()) {
				const node = texts.currentNode as Text;
				for (const word of node.data.matchAll(/\S+/g)) {
					range.setStart(node, word.index);
					range.setEnd(node, word.index + word[0].length);
					const box = range.getBoundingClientRect();
					if (!box.width) continue;
					const i = Math.floor((box.top + box.height / 2 - top) / height);
					const row = rows[i];
					rows[i] = {
						left: Math.min(row?.left ?? box.left, box.left),
						right: Math.max(row?.right ?? box.right, box.right),
					};
				}
			}
			return rows.map((row) => Math.round(row.right - row.left));
		};
		const plate = cue.getBoundingClientRect();
		const player = document
			.getElementById("movie_player")
			?.getBoundingClientRect();
		return {
			text: lines.textContent,
			rows: rowsOf(lines),
			ru: rowsOf(root?.querySelector(".ru")),
			width: plate.width,
			left: plate.left - (player?.left ?? 0),
			right: (player?.right ?? 0) - plate.right,
			player: player?.width ?? 0,
			padding: Number.parseFloat(getComputedStyle(cue).paddingLeft) * 2,
		};
	});

/** Показать фразу дорожки: видео стоит на её начале. */
async function showPhrase(page: Page, cue: { startMs: number; text: string }) {
	await setTime(page, cue.startMs + 4);
	await expect(cueText(page)).toHaveText(cue.text);
}
const phraseLike = (fits: (text: string) => boolean) => {
	const cue = REAL_PHRASES.find((phrase) => fits(phrase.text));
	if (!cue) throw new Error("нет такой фразы");
	return cue;
};

test("Э36: настоящие автосубтитры крупными буквами — ни одной фразы выше двух строк, строки ровные, фон по тексту", async () => {
	test.setTimeout(120_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openBig(context, LINES);
		let wider = 0;
		for (const cue of REAL_PHRASES) {
			await showPhrase(page, cue);
			const look = await plateLook(page);
			expect(look.rows.length, cue.text).toBeLessThanOrEqual(2);
			expect(look.ru.length, cue.text).toBeLessThanOrEqual(2);
			// Фон — по самой длинной строке: ни лишних полей, ни букв за краем.
			const spare =
				look.width - look.padding - Math.max(...look.rows, ...look.ru);
			expect(spare, cue.text).toBeLessThan(8);
			expect(spare, cue.text).toBeGreaterThan(-2);
			// Вторая строка — не одинокое слово.
			if (look.rows.length === 2)
				expect(
					Math.min(...look.rows) / Math.max(...look.rows),
					cue.text,
				).toBeGreaterThan(0.5);
			expect(look.width, cue.text).toBeLessThanOrEqual(look.player * 0.92);
			if (look.width > look.player / 2) wider++;
		}
		// Раньше плашка упиралась в половину плеера: теперь длинные фразы шире.
		expect(wider).toBeGreaterThan(20);
	});
});

test("Э36: две готовые строки от людей не рвутся на четыре; короткая реплика — как раньше, по тексту", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openBig(context, {
			id: "e2two",
			ready: "3 фраз для e2two",
		});
		await setTime(page, 1500);
		await expect(cueText(page)).toContainText("I never thought");
		expect((await plateLook(page)).rows).toHaveLength(2);
		await setTime(page, 6500);
		await expect(cueText(page)).toHaveText("Come in.");
		const short = await plateLook(page);
		expect(short.rows).toHaveLength(1);
		expect(short.width).toBeLessThan(short.player * 0.2);
		// Реплика как есть, по слову в строке, без перевода: у́же слова плашка не становится.
		await storeSettings(context, {
			"words-ex:clean-sdh": false,
			"words-ex:display": "hidden",
		});
		await setTime(page, 11_500);
		await expect(cueText(page)).toContainText("Yes.");
		await expect(ruText(page)).toHaveCount(0);
		await expect.poll(async () => (await plateLook(page)).rows.length).toBe(2);
		const words = await plateLook(page);
		expect(words.width - words.padding).toBeGreaterThan(
			Math.max(...words.rows) - 2,
		);
	});
});

test("Э36: своя ширина — наименьшая, у края плашка не вылезает, новый размер плеера — новая ширина", async () => {
	const long = phraseLike((text) => text.length > 78);
	const short = phraseLike((text) => text.length < 20);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openBig(context, LINES, { box: { w: 0.3 } });
		await showPhrase(page, short);
		expect((await plateLook(page)).width).toBeCloseTo(1360 * 0.3, 0);
		await showPhrase(page, long);
		const own = await plateLook(page);
		expect(own.rows).toHaveLength(2);
		expect(own.width).toBeGreaterThan(1360 * 0.5);

		// Плеер стал у́же (окно, выход из полного экрана) — та же фраза, но плашка внутри него.
		await playerSize(page, 900, 506);
		await expect
			.poll(async () => (await plateLook(page)).width)
			.toBeLessThanOrEqual(900 * 0.92 + 1);
		await playerSize(page, 1360, 723);
		await expect
			.poll(async () => Math.abs((await plateLook(page)).width - own.width))
			.toBeLessThan(3);

		// У левого края места — 40 % плеера: шире нельзя, даже если строк больше двух.
		await storeSettings(context, {
			"words-ex:subtitle-style": { ...BIG, place: { x: 0.2, y: 0.3 } },
		});
		await expect
			.poll(async () => (await plateLook(page)).width)
			.toBeLessThanOrEqual(1360 * 0.4 + 1);
		expect((await plateLook(page)).left).toBeGreaterThanOrEqual(-1);
	});
});

test("Э36, Claude: фраза модели шире двух строк — две части, у каждой свой перевод, запрос на деление один", async () => {
	const divided: number[] = [];
	await withExtension(BUILD_DIR, async (context, id) => {
		await fakeClaudeApi(context, {
			asrWords: 20,
			onDivide: (sentences) => divided.push(sentences),
		});
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { page, logs } = await openFakeYoutube(context, true, ASR);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2asr:en.asr: из кэша 0, переведено 2");
		expect(divided).toEqual([1]);
		await setTime(page, 1500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("So we went down there");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText("claude 1.1");
		await page.keyboard.press("ArrowRight");
		await expect(cueText(page)).toHaveText(/^and then nobody came back/);
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText("claude 1.2");
	});
});

// Этап Д2: кнопка Practice и режим страницы (F16).
const practiceButton = (page: Page) => page.locator("#words-ex-practice");
const practicePanel = (page: Page) => page.locator("#words-ex-practice-panel");
const practiceLayer = (page: Page) => page.locator("#words-ex-practice-layer");
const practiceStatus = (page: Page) => page.getByTestId("practice-status");
const callPage = (page: Page, name: string, ...args: unknown[]) =>
	page.evaluate(
		([fn, rest]) =>
			(window as unknown as Record<string, (...a: unknown[]) => void>)[fn]?.(
				...rest,
			),
		[name, args] as const,
	);
const pageValue = <T>(page: Page, name: string) =>
	page.evaluate(
		(key) => (window as unknown as Record<string, unknown>)[key] as unknown,
		name,
	) as Promise<T>;

async function enterPractice(page: Page, status = "5 lines") {
	await practiceButton(page).click();
	await expect(practiceStatus(page)).toHaveText(status);
	await expect.poll(async () => (await state(page)).paused).toBe(true);
}

/** Следы игры на странице: атрибут, слой, панель, стили. */
const practiceTraces = (page: Page) =>
	page.evaluate(
		() =>
			document.querySelectorAll(
				"html[data-words-ex-practice], #words-ex-practice-layer, #words-ex-practice-panel, #words-ex-practice-style",
			).length,
	);

const pageLook = (page: Page) =>
	page.evaluate(() => {
		const box = document
			.getElementById("movie_player")
			?.getBoundingClientRect();
		const video = document.querySelector("video");
		return {
			x: Math.round(box?.x ?? -1),
			y: Math.round(box?.y ?? -1),
			w: Math.round(box?.width ?? -1),
			h: Math.round(box?.height ?? -1),
			scrollY: Math.round(scrollY),
			rate: video?.playbackRate,
		};
	});

/** Длинная прокрученная страница и скорость 1,25 — их выход обязан вернуть. */
async function prepareLook(page: Page) {
	await page.evaluate(() => {
		const tall = document.createElement("div");
		tall.style.height = "3000px";
		document.body.append(tall);
		scrollTo(0, 60);
		const video = document.querySelector("video");
		if (video) video.playbackRate = 1.25;
	});
	await expect(practiceButton(page)).toBeVisible();
	return pageLook(page);
}

test("Д2: кнопка Practice — только у видео с дорожкой на изучаемом языке (здесь — английский)", async () => {
	for (const [id, shown] of [
		["e2e", true],
		["e2asr", true],
		["e2none", false],
		["e2de", false],
		["e2live", false],
		["e2e&slow=1", true],
	] as const)
		await withExtension(BUILD_DIR, async (context) => {
			const { page } = await openFakeYoutube(context, false, { id, ready: "" });
			if (shown) await expect(practiceButton(page)).toBeVisible();
			else {
				await page.waitForTimeout(2000);
				await expect(practiceButton(page)).toHaveCount(0);
			}
		});
});

test("Д2: кнопка переживает перерисовку ряда и SPA-переход", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, false);
		await expect(practiceButton(page)).toContainText("Practice");
		await callPage(page, "__drawRow");
		await expect(practiceButton(page)).toBeVisible();
		await callPage(page, "__navigate", "e2b");
		await expect(practiceButton(page)).toBeVisible();
		await expect(practiceButton(page)).toHaveCount(1);
		await expect(practiceButton(page)).not.toHaveAttribute("data-compact");
		await page.setViewportSize({ width: 700, height: 720 });
		await expect(practiceButton(page)).toHaveAttribute("data-compact", "");
		await callPage(page, "__navigate", "e2none");
		await expect(practiceButton(page)).toHaveCount(0);
	});
});

test("Д2: EX выключен — до нажатия сайт не тронут; Esc возвращает всё", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const json3: string[] = [];
		context.on("request", (r) => {
			if (r.url().includes("fmt=json3")) json3.push(r.url());
		});
		const { page } = await openFakeYoutube(context, false);
		await expect(nativeCaptions(page)).toBeVisible();
		const before = await prepareLook(page);
		await page.waitForTimeout(1000);
		expect(json3).toHaveLength(0);
		expect(await pageValue(page, "__ccToggles")).toBe(1);

		await enterPractice(page);
		expect(json3).toHaveLength(1);
		expect(await practiceTraces(page)).toBe(4);
		await expect(nativeCaptions(page)).toBeHidden();
		const view = page.viewportSize() ?? { width: 0, height: 0 };
		const inside = await pageLook(page);
		expect([inside.x, inside.y, inside.w]).toEqual([0, 0, view.width]);
		const panel = await practicePanel(page).boundingBox();
		expect(Math.round(panel?.y ?? 0)).toBe(inside.h);
		expect(Math.round((panel?.y ?? 0) + (panel?.height ?? 0))).toBe(
			view.height,
		);

		await page.keyboard.press("Escape");
		await expect.poll(() => practiceTraces(page)).toBe(0);
		await expect.poll(() => pageLook(page)).toEqual(before);
		await expect(nativeCaptions(page)).toBeVisible();
		expect(await powerMode(page)).toBe("off");
		expect(await pageValue(page, "__siteKeys")).toEqual([]);
		expect(await pageValue(page, "__siteKeyups")).toEqual([]);
		await page.waitForTimeout(500);
		expect((await state(page)).paused).toBe(true);
	});
});

test("Д2: EX «всегда», «Stop» — плашка и режим вернулись, субтитры заново не грузились", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const json3: string[] = [];
		context.on("request", (r) => {
			if (r.url().includes("fmt=json3")) json3.push(r.url());
		});
		const { page } = await openFakeYoutube(context);
		await setPower(page, true, "always");
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
		await setTime(page, 4500);
		await expect(cueText(page)).toHaveText("Second line.");
		const before = await prepareLook(page);

		await enterPractice(page);
		await expect(cueText(page)).toHaveCount(0);
		await page.getByTestId("practice-stop").click();
		await expect.poll(() => practiceTraces(page)).toBe(0);
		await expect.poll(() => pageLook(page)).toEqual(before);
		await expect(cueText(page)).toHaveText("Second line.");
		await expect(nativeCaptions(page)).toBeHidden();
		expect(await powerMode(page)).toBe("always");
		expect(json3).toHaveLength(1);
		expect((await state(page)).paused).toBe(true);
	});
});

test("Д2: EX «на слух» — в игре ← молчит, после выхода работает", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context);
		await setTime(page, 5500);
		await enterPractice(page);
		const { ms } = await state(page);
		await page.keyboard.press("ArrowLeft");
		await page.waitForTimeout(300);
		expect((await state(page)).ms).toBe(ms);
		await expect(cueText(page)).toHaveCount(0);
		await page.keyboard.press("Escape");
		await expect.poll(() => practiceTraces(page)).toBe(0);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 1);
	});
});

test("Д2: клавиши и клики игры не доходят до сайта", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, false);
		await enterPractice(page);
		const clear = () =>
			page.evaluate(() => {
				const w = window as unknown as Record<string, unknown[]>;
				for (const name of ["__siteKeys", "__siteKeyups"]) {
					const list = w[name];
					if (list) list.length = 0;
				}
			});
		await clear();
		const before = await state(page);
		const clicks = await pageValue<number>(page, "__videoClicks");
		const keys = ["k", "m", "f", "j", "Space", "ArrowLeft", "5"];
		for (const key of keys) await page.keyboard.press(key);
		const layer = await practiceLayer(page).boundingBox();
		if (!layer) throw new Error("нет слоя");
		// Клик по видео, потом те же клавиши: фокус панели не теряется.
		for (const key of keys) {
			await page.mouse.click(layer.x + layer.width / 2, layer.y + 60);
			await page.keyboard.press(key);
		}
		// Фокус на кнопке плеера под слоем.
		for (const key of keys) {
			await page.locator(".ytp-play-button").focus();
			await page.keyboard.press(key);
		}
		expect(await pageValue(page, "__siteKeys")).toEqual([]);
		expect(await pageValue(page, "__siteKeyups")).toEqual([]);
		expect(await pageValue(page, "__videoClicks")).toBe(clicks);
		expect(await state(page)).toEqual(before);
		expect(await practiceTraces(page)).toBe(4);

		await page.keyboard.press("Escape");
		await expect.poll(() => practiceTraces(page)).toBe(0);
		await page.keyboard.press("k");
		expect(await pageValue(page, "__siteKeys")).toEqual(["k"]);
	});
});

test("Д2: другое видео закрывает игру, на нём можно войти снова", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, false);
		const before = await prepareLook(page);
		await enterPractice(page);
		await callPage(page, "__navigate", "e2b");
		await expect.poll(() => practiceTraces(page)).toBe(0);
		expect((await pageLook(page)).rate).toBe(before.rate);
		expect(await powerMode(page)).toBe("off");
		await expect(nativeCaptions(page)).toBeVisible();
		await enterPractice(page, "1 line");
		expect(await practiceTraces(page)).toBe(4);
	});
});

test("Д2: из полного экрана — закрывает его; в игре он не открывается", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, false);
		await expect(practiceButton(page)).toBeVisible();
		await page.evaluate(() => {
			document
				.getElementById("movie_player")
				?.addEventListener("dblclick", (e) =>
					(e.currentTarget as HTMLElement).requestFullscreen(),
				);
		});
		const full = () => page.evaluate(() => !!document.fullscreenElement);
		await page.locator("#fs-player").click();
		await expect.poll(full).toBe(true);
		await practiceButton(page).evaluate((b: HTMLElement) => b.click());
		await expect.poll(() => practiceTraces(page)).toBe(4);
		expect(await full()).toBe(false);
		const layer = await practiceLayer(page).boundingBox();
		if (!layer) throw new Error("нет слоя");
		await page.mouse.dblclick(layer.x + layer.width / 2, layer.y + 60);
		await page.waitForTimeout(500);
		expect(await full()).toBe(false);
	});
});

test("Д2: реклама — слой пропускает мышь; после неё видео снова стоит", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, false);
		await enterPractice(page);
		const top = () =>
			page.evaluate(
				() => document.elementFromPoint(innerWidth / 2, innerHeight / 4)?.id,
			);
		expect(await top()).toBe("words-ex-practice-layer");
		await setAd(page, true);
		expect(await top()).not.toBe("words-ex-practice-layer");
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.play());
		await page.waitForTimeout(500);
		expect((await state(page)).paused).toBe(false);
		await setAd(page, false);
		expect(await top()).toBe("words-ex-practice-layer");
		await expect.poll(async () => (await state(page)).paused).toBe(true);
	});
});

const collectState = async (context: BrowserContext) => {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	return worker.evaluate(async () => {
		const { chrome } = globalThis as unknown as {
			chrome: {
				storage: {
					session: { get(k: string): Promise<Record<string, unknown>> };
				};
			};
		};
		const key = "words-ex:audio-collect";
		return (await chrome.storage.session.get(key))[key] as
			| { error?: string; finishedAt?: number }
			| undefined;
	});
};

test("Д2: во время «Собрать аудио» войти нельзя, сбор доходит до конца", async () => {
	test.setTimeout(90_000);
	await withExtension(
		BUILD_DIR,
		async (context, id) => {
			const { page } = await openFakeYoutube(context);
			for (let i = 0; i < CUES.length; i++) await peekIdiomCue(page, i);
			await useTone(context);
			const panel = await openEpisodePanel(context, id, "youtube:e2e");
			await expect(collectButton(panel)).toBeEnabled({ timeout: 10_000 });
			await collectButton(panel).click();
			await page.bringToFront();
			await expect
				.poll(async () => (await readAudio(context)).length, {
					timeout: 30_000,
				})
				.toBeGreaterThan(0);
			await practiceButton(page).click();
			await expect(page.getByTestId("flash")).toContainText(
				"Stop collecting audio first",
			);
			expect(await practiceTraces(page)).toBe(0);
			await expect
				.poll(async () => (await readAudio(context)).length, {
					timeout: 60_000,
				})
				.toBe(5);
			// Сбор кончился — войти можно.
			await expect
				.poll(async () => (await collectState(context))?.finishedAt)
				.toBeTruthy();
			await enterPractice(page);
		},
		"",
		AUTOPLAY,
	);
});

test("Д2: из игры «Собрать аудио» не начинается", async () => {
	test.setTimeout(60_000);
	await withExtension(
		BUILD_DIR,
		async (context, id) => {
			const { page } = await openFakeYoutube(context);
			await peekIdiomCue(page, 0);
			await useTone(context);
			await enterPractice(page);
			const { ms } = await state(page);
			const panel = await openEpisodePanel(context, id, "youtube:e2e");
			await expect(collectButton(panel)).toBeEnabled({ timeout: 10_000 });
			await collectButton(panel).click();
			await expect
				.poll(async () => (await collectState(context))?.finishedAt, {
					timeout: 15_000,
				})
				.toBeTruthy();
			expect((await collectState(context))?.error).toBe("Practice is open");
			expect(await readAudio(context)).toHaveLength(0);
			await page.bringToFront();
			expect((await state(page)).ms).toBe(ms);
			await page.getByTestId("practice-stop").click();
			await expect.poll(() => practiceTraces(page)).toBe(0);
			await expect(page.getByTestId("audio-prompt-progress")).toHaveCount(0);
		},
		"",
		AUTOPLAY,
	);
});

// Этап Д3: игра (F16). Окна фраз e2e-practice.json3 — с 700 мс до 2700 и дальше.
const PRACTICE = { id: "e2p", ready: "6 фраз для e2p" };
const RED_FROM = 700;
const gameBox = (page: Page, n: number) =>
	page.locator(`[data-testid="practice-box"][data-index="${n}"]`);
const gameBoxes = (page: Page) => page.getByTestId("practice-box");
const gameMarked = (page: Page) => page.getByTestId("practice-marked");
const gameTotal = (page: Page, name: string) =>
	page.getByTestId(`practice-total-${name}`).locator("b");
const typed = (page: Page, text: string) =>
	page.keyboard.type(text, { delay: 20 });
const waitBox = (page: Page, n = 0) =>
	expect(gameBox(page, n)).toBeFocused({ timeout: 15_000 });
const boxValues = (page: Page) =>
	gameBoxes(page).evaluateAll((els) =>
		els.map((el) => (el as HTMLTextAreaElement).value),
	);
const rateOf = (page: Page) =>
	page.locator("video").evaluate((v: HTMLVideoElement) => v.playbackRate);
const setRate = (page: Page, rate: number) =>
	page.locator("video").evaluate((v: HTMLVideoElement, r) => {
		v.playbackRate = r;
	}, rate);
const expectPaused = (page: Page) =>
	expect
		.poll(async () => (await state(page)).paused, { timeout: 10_000 })
		.toBe(true);
const expectSought = (page: Page, ms: number) =>
	expect
		.poll(async () => Math.abs((await lastSeek(page)) - ms))
		.toBeLessThanOrEqual(150);
const clearSeeks = (page: Page) =>
	page.evaluate(() => {
		(window as unknown as { __seeks: number[] }).__seeks.length = 0;
	});

async function openPractice(context: BrowserContext, enabled = false) {
	return openFakeYoutube(context, enabled, PRACTICE);
}
async function startPractice(page: Page) {
	await enterPractice(page, "4 lines");
	await page.keyboard.press("Enter");
	await waitBox(page);
}
/** Написать фразу, проверить и пойти дальше. */
async function answer(page: Page, text: string) {
	await waitBox(page);
	await typed(page, text);
	await page.keyboard.press("Enter");
	await expect(gameMarked(page)).toBeVisible();
	await page.keyboard.press("Enter");
	await expect(gameMarked(page)).toHaveCount(0);
}

test("Д3: клип от «Start» до итогов с одной клавиатуры", async () => {
	test.setTimeout(90_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		await startPractice(page);
		await answer(page, "red dogs sleep here");
		await answer(page, "blue dogs run");
		// В первой была ошибка: повтор спрашивается.
		await answer(page, "red cats sleep here");
		await answer(page, "green birds dont sing");
		await expect(page.getByTestId("practice-skip")).toBeVisible();
		await page.keyboard.press("Enter");
		await expectSought(page, 17_700);
		await answer(page, "slow fish swim");
		await expect(gameTotal(page, "phrases")).toHaveText("5");
		await expect(gameTotal(page, "right")).toHaveText("4");
		await expect(page.getByTestId("practice-missed")).toHaveCount(0);
		await page.keyboard.press("Enter");
		await expect.poll(() => practiceTraces(page)).toBe(0);
		expect((await state(page)).paused).toBe(true);
		expect(await pageValue(page, "__siteKeys")).toEqual([]);
		expect(await pageValue(page, "__siteKeyups")).toEqual([]);
	});
});

test("Д3: повтор звучит сам, «Practice missed» — до последней ошибки", async () => {
	test.setTimeout(90_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		await startPractice(page);
		await answer(page, "red cats sleep here");
		await answer(page, "blue cats run");
		await expect(page.getByTestId("practice-passing")).toHaveText(
			"Red cats sleep here.",
			{ timeout: 10_000 },
		);
		expect((await state(page)).paused).toBe(false);
		await expect(gameBoxes(page)).toHaveCount(0);
		await answer(page, "green birds don't sing");
		await page.keyboard.press("Enter");
		await answer(page, "slow fish swim");
		await expect(page.getByTestId("practice-missed")).toContainText(
			"Practice 1 line again",
		);
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("practice-progress")).toHaveText(
			"Missed 1 of 1",
		);
		await answer(page, "blue dogs run");
		await expect(page.getByTestId("practice-missed")).toHaveCount(0);
		await expect(page.getByTestId("practice-missed")).toHaveCount(0);
	});
});

test("Д3: «Repeated lines: Type» — повтор спрашивается и после верного ответа", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		await enterPractice(page, "4 lines");
		await page.getByTestId("practice-repeats-type").click();
		await expect(practiceStatus(page)).toHaveText("5 lines");
		await page.keyboard.press("Enter");
		await answer(page, "red cats sleep here");
		await answer(page, "blue dogs run");
		await waitBox(page);
		await expect(page.getByTestId("practice-progress")).toHaveText(
			"Phrase 4 of 6",
		);
	});
});

test("Д3: субтитры нигде не видны до проверки", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context, true);
		await setPower(page, true, "always");
		await enterPractice(page, "4 lines");
		const hidden = async () => {
			const html = await practicePanel(page).evaluate(
				(host) => host.shadowRoot?.innerHTML ?? "",
			);
			expect(html).not.toMatch(/\b(red|cats|sleep)\b/i);
			await expect(nativeCaptions(page)).toBeHidden();
			await expect(page.locator("#words-ex-overlay")).toBeHidden();
		};
		await hidden();
		await page.keyboard.press("Enter");
		await hidden();
		await waitBox(page);
		await hidden();
		await expectPaused(page);
		await hidden();
		await typed(page, "a");
		await page.keyboard.press("Enter");
		await expect(gameMarked(page)).toContainText("Red");
		await expect(gameMarked(page)).toContainText("cats");
	});
});

test("Д3: клетки и клавиши", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		await setRate(page, 1.25);
		await startPractice(page);
		await expectPaused(page);
		await page.keyboard.press("Space");
		await waitBox(page, 0);
		await page.keyboard.press("Tab");
		await waitBox(page, 1);
		await page.keyboard.press("Shift+Tab");
		await waitBox(page, 0);
		await page.keyboard.press("ArrowRight");
		await waitBox(page, 1);
		await page.keyboard.press("ArrowLeft");
		await waitBox(page, 0);
		await page.keyboard.press("Tab");
		await page.keyboard.press("Backspace");
		await waitBox(page, 0);

		await page.keyboard.insertText("red cats sleep here");
		expect(await boxValues(page)).toEqual(["red", "cats", "sleep", "here"]);
		await page.keyboard.press("Enter");
		await page.keyboard.press("Enter");
		// «Blue dogs run.»: помощь по одному слову.
		await waitBox(page);
		await page.keyboard.press("ArrowUp");
		await expect(gameBox(page, 0)).toHaveValue("B");
		await page.keyboard.press("Shift+ArrowUp");
		await expect(gameBox(page, 0)).toHaveValue("Blue");

		await expectPaused(page);
		await clearSeeks(page);
		await page.keyboard.press("ArrowDown");
		await expectSought(page, 5200);
		await expectPaused(page);
		expect(await rateOf(page)).toBe(1.25);
		await clearSeeks(page);
		await page.keyboard.press("Shift+ArrowDown");
		await expectSought(page, 5200);
		expect(await rateOf(page)).toBe(0.7);
		await expectPaused(page);
		await expect.poll(() => rateOf(page)).toBe(1.25);
		await expect(gameBox(page, 0)).toHaveValue("Blue");

		await page.keyboard.press("Control+Enter");
		await expect.poll(() => boxValues(page)).toEqual(["Blue", "dogs", "run"]);
		await expect(gameMarked(page)).toHaveCount(0);
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("practice-verdict")).toContainText(
			"Shown to you",
		);
		await page.keyboard.press("Enter");
		await waitBox(page);
		await page.keyboard.press("Meta+Enter");
		await expect(gameBox(page, 1)).toHaveValue("birds");
	});
});

test("Д3: печать, пока звучит; буквы и фокус не уходят", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		await startPractice(page);
		expect((await state(page)).paused).toBe(false);
		await page.keyboard.type("red cats", { delay: 0 });
		expect((await boxValues(page)).slice(0, 2)).toEqual(["red", "cats"]);
		await expectPaused(page);
		expect((await boxValues(page)).slice(0, 2)).toEqual(["red", "cats"]);
		await waitBox(page, 1);
		const { ms } = await state(page);
		const panel = await practicePanel(page).boundingBox();
		const layer = await practiceLayer(page).boundingBox();
		if (!panel || !layer) throw new Error("нет панели или слоя");
		const clicks = await pageValue<number>(page, "__videoClicks");
		await page.mouse.click(panel.x + 8, panel.y + 80);
		await waitBox(page, 1);
		await page.mouse.click(layer.x + layer.width / 2, layer.y + 40);
		await waitBox(page, 1);
		await page.keyboard.press("Tab");
		await typed(page, "kmfj");
		await page.keyboard.press("Space");
		await waitBox(page, 3);
		expect(await boxValues(page)).toEqual(["red", "cats", "kmfj", ""]);
		expect(await pageValue(page, "__siteKeys")).toEqual([]);
		expect(await pageValue(page, "__siteKeyups")).toEqual([]);
		expect(await pageValue(page, "__videoClicks")).toBe(clicks);
		expect(await state(page)).toEqual({ ms, paused: true });
	});
});

test("Д3: реклама посреди фразы, на клетках и на медленном повторе", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		await setRate(page, 1.25);
		await enterPractice(page, "4 lines");
		const start = page.getByTestId("practice-start");
		await setAd(page, true);
		await expect(start).toBeDisabled();
		await setAd(page, false);
		await expect(start).toBeEnabled();
		await page.keyboard.press("Enter");
		await waitBox(page);

		// Реклама — чужое место видео; после неё — снова наша фраза.
		const advert = async () => {
			await setAd(page, true);
			await expect(page.getByTestId("practice-ad")).toBeVisible();
			await expect(gameBoxes(page)).toHaveCount(0);
			await setTime(page, 15_000);
			await page.locator("video").evaluate((v: HTMLVideoElement) => v.play());
			await page.waitForTimeout(300);
			expect((await state(page)).paused).toBe(false);
			await clearSeeks(page);
			await setAd(page, false);
		};
		const kept = async () => {
			await waitBox(page);
			await expect(gameBox(page, 0)).toHaveValue("re");
			await expect(gameBoxes(page)).toHaveCount(4);
		};
		await page.keyboard.type("re", { delay: 0 });
		await advert();
		await expectSought(page, RED_FROM);
		await kept();
		await expectPaused(page);
		expect((await state(page)).ms).toBeLessThan(2900);

		await advert();
		await expectPaused(page);
		await kept();

		await clearSeeks(page);
		await page.keyboard.press("Shift+ArrowDown");
		await expectSought(page, RED_FROM);
		expect(await rateOf(page)).toBe(0.7);
		await advert();
		await expectSought(page, RED_FROM);
		await expect.poll(() => rateOf(page)).toBe(0.7);
		await page.keyboard.press("Escape");
		await expect.poll(() => practiceTraces(page)).toBe(0);
		expect(await rateOf(page)).toBe(1.25);
		expect((await state(page)).paused).toBe(true);
	});
});

test("Д3: автосубтитры — предупреждение и «I was right» с клавиатуры", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, false, {
			id: "e2asr",
			ready: "",
		});
		await practiceButton(page).click();
		await expect(practiceStatus(page)).toContainText(/\d+ lines/);
		await expect(page.getByTestId("practice-warn-asr")).toBeVisible();
		await page.keyboard.press("Enter");
		await waitBox(page);
		await typed(page, "x");
		await page.keyboard.press("Enter");
		const right = page.getByTestId("practice-right");
		await expect(right).toBeVisible();
		for (let i = 0; i < 10; i++) {
			await page.keyboard.press("Tab");
			if (await right.evaluate((el) => el.matches(":focus"))) break;
		}
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("practice-verdict")).toHaveText(
			"Counted as right",
		);
		await expect(gameMarked(page)).toBeVisible();
		// Return на самой кнопке снял бы отметку: дальше — с «Next».
		await page.keyboard.press("Tab");
		await page.keyboard.press("Enter");
		await expect(gameMarked(page)).toHaveCount(0);
		const rest = Number(
			/\d+$/.exec(
				(await page.getByTestId("practice-progress").textContent()) ?? "",
			)?.[0],
		);
		for (let i = 1; i < rest; i++) {
			await waitBox(page);
			await typed(page, "x");
			await page.keyboard.press("Enter");
			await page.keyboard.press("Enter");
		}
		await expect(gameTotal(page, "phrases")).toHaveText(String(rest));
		await expect(page.getByTestId("practice-missed")).toHaveText(
			`Practice ${rest - 1} lines again`,
		);
	});
});

test("Д3: субтитры от людей — ни предупреждения, ни «I was right»", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		await enterPractice(page, "4 lines");
		await expect(page.getByTestId("practice-warn-asr")).toHaveCount(0);
		await page.keyboard.press("Enter");
		await waitBox(page);
		await typed(page, "x");
		await page.keyboard.press("Enter");
		await expect(gameMarked(page)).toBeVisible();
		await expect(page.getByTestId("practice-right")).toHaveCount(0);
	});
});

test("Д3: уровень, подсказка и повторы помнятся", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		await enterPractice(page, "4 lines");
		const picked = ["level-few", "hint-length", "repeats-type"];
		for (const id of picked) await page.getByTestId(`practice-${id}`).click();
		await page.keyboard.press("Enter");
		await expect(gameBoxes(page)).toHaveCount(1, { timeout: 10_000 });
		await expect(gameBoxes(page)).toBeFocused();
		await expect(practicePanel(page).locator(".given")).toHaveCount(3);
		await expect(practicePanel(page).locator(".hint")).toHaveText(/^·+$/);
		await page.reload();
		await practiceButton(page).click();
		for (const id of picked)
			await expect(page.getByTestId(`practice-${id}`)).toHaveAttribute(
				"aria-pressed",
				"true",
			);
	});
});

const practiceBlur = (page: Page) => page.locator("#words-ex-practice-blur");
/** Доля кадра под полосой; низ и бока обязаны совпасть с кадром. */
const blurShare = async (page: Page) => {
	const strip = await practiceBlur(page).boundingBox();
	const video = await page.locator("video").boundingBox();
	if (!strip || !video) throw new Error("нет полосы или видео");
	expect(Math.abs(strip.x - video.x)).toBeLessThan(1);
	expect(Math.abs(strip.width - video.width)).toBeLessThan(1);
	expect(
		Math.abs(strip.y + strip.height - video.y - video.height),
	).toBeLessThan(1);
	return strip.height / video.height;
};

test("Д3: полоса размытия — до проверки, снята на проверенной и в итогах", async () => {
	test.setTimeout(90_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		const blur = practiceBlur(page);
		await enterPractice(page, "4 lines");
		await expect(blur).toBeVisible();
		expect(
			await blur.evaluate((el) => getComputedStyle(el).backdropFilter),
		).toBe("blur(18px)");
		await setAd(page, true);
		await expect(blur).toBeHidden();
		await setAd(page, false);
		await expect(blur).toBeVisible();
		await page.getByTestId("practice-blur").click();
		await expect(blur).toBeHidden();
		await page.getByTestId("practice-blur").click();
		await page.keyboard.press("Enter");
		await expect(blur).toBeVisible();
		await waitBox(page);
		await expect(blur).toBeVisible();
		await typed(page, "red cats sleep here");
		await page.keyboard.press("Enter");
		await expect(blur).toBeHidden();
		await page.keyboard.press("Enter");
		await expect(blur).toBeVisible();
		await answer(page, "blue dogs run");
		await expect(page.getByTestId("practice-passing")).toBeVisible({
			timeout: 10_000,
		});
		await expect(blur).toBeVisible();
		await answer(page, "green birds don't sing");
		await page.keyboard.press("Enter");
		await answer(page, "slow fish swim");
		await expect(page.getByTestId("practice-summary")).toBeVisible();
		await expect(blur).toBeHidden();
		// У последней фразы запас до конца ролика: автоперехода нет.
		expect(
			await page.locator("video").evaluate((v: HTMLVideoElement) => v.ended),
		).toBe(false);
	});
});

test("Д3: край полосы тянется, высота помнится; без «lyrics» размытия нет", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		const clicks = await pageValue<number>(page, "__videoClicks");
		await enterPractice(page, "4 lines");
		expect(await blurShare(page)).toBeCloseTo(0.35, 1);
		const grip = await page
			.locator("#words-ex-practice-blur-grip")
			.boundingBox();
		const video = await page.locator("video").boundingBox();
		if (!grip || !video) throw new Error("нет края или видео");
		await page.mouse.move(grip.x + grip.width / 2, grip.y + 6);
		await page.mouse.down();
		await page.mouse.move(
			grip.x + grip.width / 2,
			video.y + video.height * 0.4,
			{ steps: 4 },
		);
		await page.mouse.up();
		expect(Math.abs((await blurShare(page)) - 0.6)).toBeLessThan(0.02);
		expect(await pageValue(page, "__videoClicks")).toBe(clicks);
		await page.reload();
		await practiceButton(page).click();
		await expect(practiceBlur(page)).toBeVisible();
		expect(Math.abs((await blurShare(page)) - 0.6)).toBeLessThan(0.02);
		await page.setViewportSize({ width: 700, height: 720 });
		await page.locator("video").evaluate((v: HTMLVideoElement) => {
			v.style.cssText = "position:absolute;left:0;top:40px";
		});
		await expect
			.poll(async () => Math.abs((await blurShare(page)) - 0.6))
			.toBeLessThan(0.02);
		await page.keyboard.press("Escape");
		await page.locator("video").evaluate((v) => {
			v.style.cssText = "";
		});
		await callPage(page, "__navigate", "e2b");
		await practiceButton(page).click();
		await expect(practiceStatus(page)).toHaveText("1 line");
		await expect(practiceBlur(page)).toBeHidden();
	});
});

test("Д3: выход посреди звука и уход на другое видео", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context, true);
		await setRate(page, 1.25);
		await startPractice(page);
		await page.keyboard.press("Shift+ArrowDown");
		await expect.poll(() => rateOf(page)).toBe(0.7);
		await page.keyboard.press("Escape");
		await expect.poll(() => practiceTraces(page)).toBe(0);
		expect(await rateOf(page)).toBe(1.25);
		expect((await state(page)).paused).toBe(true);
		expect(await powerMode(page)).toBe("hear");

		await startPractice(page);
		await callPage(page, "__navigate", "e2b");
		await expect.poll(() => practiceTraces(page)).toBe(0);
		await practiceButton(page).click();
		await expect(page.getByTestId("practice-start")).toBeEnabled();
		await expect(gameBoxes(page)).toHaveCount(0);
	});
});

test("Д3: видео запустили мимо игры — снова пауза", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, false, {
			id: "e2b",
			ready: "",
		});
		await enterPractice(page, "1 line");
		const push = async () => {
			await expectPaused(page);
			const { ms } = await state(page);
			await page
				.locator("video")
				.evaluate((v: HTMLVideoElement) => v.play().catch(() => undefined));
			await expectPaused(page);
			expect((await state(page)).ms - ms).toBeLessThan(300);
		};
		await push();
		await page.keyboard.press("Enter");
		await waitBox(page);
		await typed(page, "other");
		await push();
		await expect(gameBox(page, 0)).toHaveValue("other");
		await page.keyboard.press("Enter");
		await push();
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("practice-summary")).toBeVisible();
	});
});

// Этап Д4: круги и старт с места (F16).
const LONG = { id: "e2long", ready: "" };
const longLine = (k: number) =>
	`go x${"abcdefg"[Math.floor(k / 7)]}${"abcdefg"[k % 7]}`;
/** 45 фраз на тот же ролик: больше 40 — игра идёт кругами. */
function longCaptions() {
	const events = Array.from({ length: 45 }, (_, k) => ({
		tStartMs: 600 + 400 * k,
		dDurationMs: 300,
		segs: [{ utf8: `${longLine(k)}.` }],
	}));
	return JSON.stringify({ wireMagic: "pb3", events });
}

test("Д4: больше 40 строк — круги по 20 с одной клавиатуры", async () => {
	test.setTimeout(180_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, false, LONG);
		await enterPractice(page, "45 lines, 20 at a time");
		await page.keyboard.press("Enter");
		for (let k = 0; k < 20; k++)
			await answer(page, k === 6 ? "go no" : longLine(k));
		await expect(gameTotal(page, "phrases")).toHaveText("20");
		await expect(page.getByTestId("practice-missed")).toContainText(
			"Practice 1 line again",
		);
		await expect(page.getByTestId("practice-next-round")).toHaveText("Next 20");
		await page.keyboard.press("Enter");
		await answer(page, longLine(6));
		await expect(page.getByTestId("practice-missed")).toHaveCount(0);
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("practice-progress")).toHaveText(
			"Round 2 of 3 · Phrase 21 of 45",
		);
		await waitBox(page);
		await answer(page, longLine(20));
		await expect(page.getByTestId("practice-progress")).toHaveText(
			"Round 2 of 3 · Phrase 22 of 45",
		);
		expect(await pageValue(page, "__siteKeys")).toEqual([]);
	});
});

test("Д4: старт с текущего места", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		const stand = async (ms: number) => {
			await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
			await setTime(page, ms);
		};
		const here = page.getByTestId("practice-here");
		await stand(2000);
		await enterPractice(page, "4 lines");
		await expect(page.getByTestId("practice-start")).toBeEnabled();
		await expect(here).toHaveCount(0);
		await page.keyboard.press("Escape");
		await expect.poll(() => practiceTraces(page)).toBe(0);
		await stand(9000);
		await enterPractice(page, "4 lines");
		await expect(here).toHaveText("From 0:09");
		await clearSeeks(page);
		await here.click();
		await waitBox(page);
		await expectSought(page, 7700);
		await expect(page.getByTestId("practice-progress")).toHaveText(
			"Phrase 4 of 6",
		);
		await expect(gameBoxes(page)).toHaveCount(4);
	});
});

// Память игры (Д4b).
const practiceRow = async (context: BrowserContext, id = "e2p") =>
	(await readDb(
		context,
		"practice",
		`youtube:${id}:en.human`,
	)) as PracticeRow | null;
/** Дождаться записи: столько ответов легло в строки. */
const waitTries = (context: BrowserContext, n: number, id = "e2p") =>
	expect
		.poll(async () =>
			((await practiceRow(context, id))?.lines ?? []).reduce(
				(sum, line) => sum + line.tries,
				0,
			),
		)
		.toBe(n);
async function reenter(page: Page, status = "4 lines") {
	await page.reload();
	await practiceButton(page).click();
	await expect(practiceStatus(page)).toHaveText(status);
	await expect(page.getByTestId("practice-start")).toBeEnabled();
}
const practiceContinue = (page: Page) => page.getByTestId("practice-continue");

test("Д4: перезагрузка посреди игры теряет только текущую фразу", async () => {
	test.setTimeout(120_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		await startPractice(page);
		await answer(page, "red cats sleep here");
		await answer(page, "blue dogs run");
		await waitBox(page);
		await typed(page, "green birds dont sing");
		await page.keyboard.press("Enter");
		await expect(gameMarked(page)).toBeVisible();
		// Проверена без «Next» — текущая фраза.
		await reenter(page);
		await expect(practiceContinue(page)).toHaveText("Continue from 5");
		await page.keyboard.press("Enter");
		await waitBox(page);
		await expectSought(page, 11_700);
		expect(await boxValues(page)).toEqual(["", "", "", ""]);
		await answer(page, "green birds dont sing");
		await page.keyboard.press("Enter");
		await answer(page, "slow dogs swim");
		await expect(gameTotal(page, "phrases")).toHaveText("4");
		await expect(gameTotal(page, "accuracy")).toHaveText("93%");
		await waitTries(context, 4);
		await reenter(page);
		await expect(page.getByTestId("practice-best")).toHaveText("Best 93%");
	});
});

test("Д4: «Continue» — в итоги и во второй круг", async () => {
	test.setTimeout(150_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		await startPractice(page);
		await answer(page, "red cats sleep here");
		await answer(page, "blue cats run");
		await answer(page, "green birds dont sing");
		await page.keyboard.press("Enter");
		await answer(page, "slow dogs swim");
		await expect(page.getByTestId("practice-missed")).toContainText(
			"Practice 2 lines again",
		);
		await waitTries(context, 4);

		await reenter(page);
		await expect(practiceContinue(page)).toHaveText("Back to results");
		await page.keyboard.press("Enter");
		await expect(gameTotal(page, "phrases")).toHaveText("4");
		await expect(gameTotal(page, "accuracy")).toHaveText("86%");
		await expect(page.getByTestId("practice-missed")).toContainText(
			"Practice 2 lines again",
		);
		await page.keyboard.press("Enter");
		await answer(page, "blue dogs run");
		await waitTries(context, 5);

		await reenter(page);
		await expect(practiceContinue(page)).toHaveText("Continue missed · 1");
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("practice-progress")).toHaveText(
			"Missed 2 of 2",
		);
		await answer(page, "slow fish swim");
		await expect(page.getByTestId("practice-missed")).toHaveCount(0);
		await waitTries(context, 6);

		await reenter(page);
		await expect(practiceContinue(page)).toHaveCount(0);
		await expect(page.getByTestId("practice-start")).toHaveText("Start");
		await expect(page.getByTestId("practice-best")).toHaveText("Best 86%");
	});
});

test("Д4: «Start over» — прежнее место цело до первого ответа", async () => {
	test.setTimeout(120_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		await startPractice(page);
		await answer(page, "red cats sleep here");
		await answer(page, "blue dogs run");
		await waitTries(context, 2);
		await reenter(page);
		await page.getByTestId("practice-start").click();
		await waitBox(page);
		await page.keyboard.press("Escape");
		await expect.poll(() => practiceTraces(page)).toBe(0);
		await practiceButton(page).click();
		await expect(practiceContinue(page)).toHaveText("Continue from 5");
		await page.getByTestId("practice-start").click();
		await answer(page, "red dogs sleep here");
		await waitTries(context, 3);
		await reenter(page);
		await expect(practiceContinue(page)).toHaveText("Continue from 3");
		await page.keyboard.press("Enter");
		await answer(page, "blue dogs run");
		// В новом проходе строка с ошибкой: повтор спрашивается.
		await waitBox(page);
		await expect(page.getByTestId("practice-progress")).toHaveText(
			"Phrase 4 of 6",
		);
	});
});

test("Д4: круг после перезагрузки остаётся прежним", async () => {
	test.setTimeout(150_000);
	await withExtension(BUILD_DIR, async (context) => {
		const status = "45 lines, 20 at a time";
		const { page } = await openFakeYoutube(context, false, LONG);
		await enterPractice(page, status);
		await page.keyboard.press("Enter");
		for (let k = 0; k < 5; k++) await answer(page, longLine(k));
		await waitTries(context, 5, "e2long");
		await reenter(page, status);
		await expect(practiceContinue(page)).toHaveText("Continue from 6");
		await page.keyboard.press("Enter");
		for (let k = 5; k < 20; k++) await answer(page, longLine(k));
		await expect(gameTotal(page, "phrases")).toHaveText("20");
		await expect(page.getByTestId("practice-next-round")).toHaveText("Next 20");
	});
});

test("Д4: размытие помнится для видео", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		const blur = page.getByTestId("practice-blur");
		const pressed = (on: boolean) =>
			expect(blur).toHaveAttribute("aria-pressed", String(on));
		const saved = async (id: string) => (await practiceRow(context, id))?.blur;
		await enterPractice(page, "4 lines");
		await pressed(true);
		await blur.click();
		await expect.poll(() => saved("e2p")).toBe(false);
		await reenter(page);
		await pressed(false);

		await callPage(page, "__navigate", "e2b");
		await expect.poll(() => practiceTraces(page)).toBe(0);
		await practiceButton(page).click();
		await expect(practiceStatus(page)).toHaveText("1 line");
		await expect(page.getByTestId("practice-start")).toBeEnabled();
		await pressed(false);
		await blur.click();
		await expect.poll(() => saved("e2b")).toBe(true);
		await reenter(page, "1 line");
		await pressed(true);

		await callPage(page, "__navigate", "e2p");
		await expect.poll(() => practiceTraces(page)).toBe(0);
		await practiceButton(page).click();
		await expect(practiceStatus(page)).toHaveText("4 lines");
		await expect(page.getByTestId("practice-start")).toBeEnabled();
		await pressed(false);
		expect(await pageValue(page, "__siteKeys")).toEqual([]);
	});
});

// Напевки, ✕ на слове и «Skip line» (F16).
function songCaptions() {
	const texts = [
		"Harbor, ooh na-na",
		"Brrr red cats",
		"Skrrt wub",
		"Blue brrr",
		"Skrrt wub",
		"Green birds",
	];
	const events = texts.map((utf8, k) => ({
		tStartMs: 1000 + 1500 * k,
		dDurationMs: 1000,
		segs: [{ utf8 }],
	}));
	return JSON.stringify({ wireMagic: "pb3", events });
}

test("Practice: напевки на виду, ✕ и «Skip line» помнятся для видео", async () => {
	test.setTimeout(120_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, false, {
			id: "e2song",
			ready: "",
		});
		const row = () => practiceRow(context, "e2song");
		await enterPractice(page, "5 lines");
		await page.keyboard.press("Enter");
		await waitBox(page);
		await expect(gameBoxes(page)).toHaveCount(1);
		await expect(practicePanel(page).locator(".sound")).toHaveText([
			"ooh",
			"na-na",
		]);
		await answer(page, "harbor");

		// ✕ виден только под мышью; фокус остаётся в клетке.
		await waitBox(page);
		const cross = page.getByTestId("practice-mute-word").first();
		await expect(cross).toHaveCSS("opacity", "0");
		await gameBox(page, 0).hover();
		await expect(cross).toHaveCSS("opacity", "0.4");
		await cross.click();
		await expect(gameBox(page, 0)).toHaveCount(0);
		await waitBox(page, 1);
		await typed(page, "red cats");
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("practice-verdict")).toHaveText("Every word");
		await page.keyboard.press("Enter");

		await waitBox(page);
		await page.keyboard.press("Shift+Enter");
		// «Blue brrr»: то же слово в другой строке не спрашивается.
		await expect(gameBoxes(page)).toHaveCount(1, { timeout: 10_000 });
		await expect(practicePanel(page).locator(".given")).toHaveText("brrr");
		await answer(page, "blue");
		// Повтор убранной строки звучит с текстом.
		await answer(page, "green birds");
		await expect(gameTotal(page, "phrases")).toHaveText("4");
		await expect(gameTotal(page, "accuracy")).toHaveText("100%");
		await expect
			.poll(async () => (await row())?.muted)
			.toEqual({ words: ["brrr"], lines: ["skrrt wub"] });

		await reenter(page, "4 lines");
		const back = page.getByTestId("practice-unmute");
		await expect(back).toHaveText(["brrr ↩", "skrrt wub ↩"]);
		await back.last().click();
		await expect(practiceStatus(page)).toHaveText("5 lines");
		await reenter(page, "5 lines");
		await expect(back).toHaveText(["brrr ↩"]);
		expect(await pageValue(page, "__siteKeys")).toEqual([]);
	});
});

test("Practice: меню «Help» — мышью и с клавиатуры, Esc закрывает его, а не игру", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		const help = page.getByTestId("practice-help");
		const menu = page.getByTestId("practice-menu");
		await page.setViewportSize({ width: 1024, height: 600 });
		await startPractice(page);
		await help.click();
		// Меню целиком на панели и ничем не закрыто.
		const box = await menu.boundingBox();
		const panel = await practicePanel(page).boundingBox();
		if (!box || !panel) throw new Error("нет меню или панели");
		expect(box.y).toBeGreaterThanOrEqual(panel.y);
		await waitBox(page);
		await page.getByTestId("practice-word").click();
		await expect(gameBox(page, 0)).toHaveValue("Red");
		await expect(menu).toHaveCount(0);
		await waitBox(page);
		await help.click();
		await page.keyboard.press("Escape");
		await expect(menu).toHaveCount(0);
		expect(await practiceTraces(page)).toBe(4);
		await page.keyboard.press("Enter");
		await expect(gameMarked(page)).toBeVisible();
		for (let i = 0; i < 10; i++) {
			await page.keyboard.press("Tab");
			if (await help.evaluate((el) => el.matches(":focus"))) break;
		}
		await page.keyboard.press("Enter");
		await expect(menu).toBeVisible();
		await page.keyboard.press("Tab");
		await page.keyboard.press("Enter");
		await expect(menu).toHaveCount(0);
		expect(await rateOf(page)).toBe(0.7);
		await page.keyboard.press("Enter");
		await expect(gameMarked(page)).toHaveCount(0);
		expect(await pageValue(page, "__siteKeys")).toEqual([]);
	});
});

test("Practice: клип доигрывает под итогами и встаёт до конца", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, false, {
			id: "e2b",
			ready: "",
		});
		await enterPractice(page, "1 line");
		await page.keyboard.press("Enter");
		await waitBox(page);
		await typed(page, "other");
		await page.keyboard.press("Enter");
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("practice-summary")).toBeVisible();
		const paused = async () => (await state(page)).paused;
		await expect.poll(paused).toBe(false);
		await page.keyboard.press("Space");
		await expect.poll(paused).toBe(true);
		await page.keyboard.press("Space");
		await expect.poll(paused).toBe(false);
		const total = await page
			.locator("video")
			.evaluate((v: HTMLVideoElement) => v.duration * 1000);
		await setTime(page, total - 1500);
		await expectPaused(page);
		const { ms } = await state(page);
		expect(ms).toBeGreaterThan(total - 400);
		expect(
			await page.locator("video").evaluate((v: HTMLVideoElement) => v.ended),
		).toBe(false);
		// Итоги на месте, с конца клип не запускается.
		await page.keyboard.press("Space");
		expect(await paused()).toBe(true);
		await expect(page.getByTestId("practice-summary")).toBeVisible();
		expect(await pageValue(page, "__siteKeyups")).toEqual([]);
	});
});

/** Перетащить ползунок YouTube на это место. */
async function dragTo(page: Page, ms: number) {
	const bar = await page.locator(".ytp-progress-bar").boundingBox();
	const total = await page
		.locator("video")
		.evaluate((v: HTMLVideoElement) => v.duration * 1000);
	if (!bar) throw new Error("нет ползунка");
	const y = bar.y + bar.height / 2;
	await page.mouse.move(bar.x + bar.width / 2, y);
	await page.mouse.down();
	await page.mouse.move(bar.x + (bar.width * ms) / total, y, { steps: 5 });
	await page.mouse.up();
}

test("Practice: ползунок на старте — начать с места", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		await enterPractice(page, "4 lines");
		await dragTo(page, 7000);
		const here = page.getByTestId("practice-here");
		await expect(here).toHaveText(/^Start from 0:0[67]$/);
		expect((await state(page)).paused).toBe(true);
		await clearSeeks(page);
		await page.keyboard.press("Enter");
		await waitBox(page);
		await expect(page.getByTestId("practice-progress")).toHaveText(
			"Phrase 4 of 6",
		);
		expect(await pageValue(page, "__siteKeys")).toEqual([]);
	});
});

test("Practice: ползунок в игре — вперёд, назад и к итогам", async () => {
	test.setTimeout(120_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		const progress = page.getByTestId("practice-progress");
		await startPractice(page);
		await answer(page, "red cats sleep here");
		await waitBox(page);
		await typed(page, "blue");
		// Вперёд, через «Blue…» и повтор.
		await dragTo(page, 11_000);
		await expect(progress).toHaveText("Phrase 5 of 6");
		await answer(page, "green birds dont sing");
		// Назад: пропущенная «Blue…» спрашивается, клетки пустые.
		await dragTo(page, 4900);
		await expect(progress).toHaveText("Phrase 3 of 6");
		await waitBox(page);
		expect(await boxValues(page)).toEqual(["", "", ""]);
		await answer(page, "blue dogs run");
		// Дальше — сразу последняя: «Green…» уже написана.
		await expect(progress).toHaveText("Phrase 6 of 6");
		await dragTo(page, 19_600);
		await expect(gameTotal(page, "phrases")).toHaveText("3");
		await expect(page.getByTestId("practice-missed")).toHaveCount(0);
		await expectPaused(page);
		expect(
			await page.locator("video").evaluate((v: HTMLVideoElement) => v.ended),
		).toBe(false);
		// Одну строку перепрыгнули: рекорда нет.
		await waitTries(context, 3);
		expect(await practiceRow(context)).not.toHaveProperty("best");
		expect(await pageValue(page, "__siteKeys")).toEqual([]);
	});
});

test("Practice: ползунок внутри строки — ещё раз; кнопки плеера не работают", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		await startPractice(page);
		await expectPaused(page);
		await typed(page, "red");
		await clearSeeks(page);
		await dragTo(page, 1800);
		await expectSought(page, RED_FROM);
		await waitBox(page);
		expect((await boxValues(page))[0]).toBe("red");
		await expectPaused(page);
		const button = await page.locator(".ytp-play-button").boundingBox();
		if (!button) throw new Error("нет кнопки");
		const under = await page.evaluate(
			([x, y]) => document.elementFromPoint(x, y)?.className,
			[button.x + 5, button.y + 5] as const,
		);
		expect(under).not.toContain("ytp-");
		// Выход возвращает ползунок сайту.
		await page.keyboard.press("Escape");
		expect(
			await page.evaluate(() =>
				document.documentElement.hasAttribute("data-words-ex-practice-seek"),
			),
		).toBe(false);
	});
});

// Этап Д5: перевод, вопрос о цене, дневник.
const gameMeaning = (page: Page) => page.getByTestId("practice-translation");
const gameAsk = (page: Page) => page.getByTestId("practice-ask");
const ASR_PRACTICE = { id: "e2asr", ready: "" };

test("Д5: EX выключен — игра переводит, повторный вход — из кэша", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context);
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { page, logs } = await openFakeYoutube(context, false);
		await expect(practiceButton(page)).toBeVisible();
		await page.waitForTimeout(1000);
		expect(api).toMatchObject({ prepare: 0, batch: 0 });
		await enterPractice(page);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2e:en.human: из кэша 0, переведено 5");
		expect(api).toMatchObject({ prepare: 1, batch: 1 });
		expect(await powerMode(page)).toBe("off");
		await expect(page.locator("#words-ex-overlay")).toBeHidden();
		await page.keyboard.press("Escape");
		await expect.poll(() => practiceTraces(page)).toBe(0);
		await expect(ruText(page)).toHaveCount(0);

		await enterPractice(page);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2e:en.human: из кэша 5, переведено 0");
		expect(api).toMatchObject({ prepare: 1, batch: 1 });
	});
});

test("Д5: перевод — после проверки и по ⌥↑", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		await startPractice(page);
		await expectPaused(page);
		await expect(gameMeaning(page)).toHaveCount(0);
		await page.keyboard.press("Alt+ArrowUp");
		await expect(gameMeaning(page)).toHaveText("ru: Red cats sleep here.");
		await waitBox(page);
		await typed(page, "red cats sleep here");
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("practice-verdict")).toHaveText("Every word");
		await expect(gameMeaning(page)).toHaveText("ru: Red cats sleep here.");
		await page.keyboard.press("Enter");
		await waitBox(page);
		await expect(gameMeaning(page)).toHaveCount(0);
		await typed(page, "blue dogs run");
		await page.keyboard.press("Enter");
		await expect(gameMeaning(page)).toHaveText("ru: Blue dogs run.");
		expect(await pageValue(page, "__siteKeys")).toEqual([]);
	});
});

test("Д5: вопрос о платном переводе — с клавиатуры", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context);
		await chooseProvider(context, id, "anthropic", TEST_KEY, { ask: true });
		const { page, logs } = await openPractice(context);
		await enterPractice(page, "4 lines");
		await expect(gameAsk(page)).toContainText(
			"Translate the episode with Claude Haiku 5.5?",
		);
		expect(api).toMatchObject({ prepare: 0, batch: 0 });
		const yes = page.getByTestId("practice-ask-yes");
		for (let i = 0; i < 10; i++) {
			await page.keyboard.press("Tab");
			if (await yes.evaluate((el) => el.matches(":focus"))) break;
		}
		await page.keyboard.press("Enter");
		await expect(gameAsk(page)).toHaveCount(0);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2p:en.human: из кэша 0, переведено 6");
		expect(api).toMatchObject({ prepare: 1, batch: 1 });
		await page.keyboard.press("Enter");
		await waitBox(page);
	});
});

test("Д5: Start без ответа — вопрос только по ⌥↑", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context);
		await chooseProvider(context, id, "anthropic", TEST_KEY, { ask: true });
		const { page } = await openPractice(context);
		await startPractice(page);
		await typed(page, "red cats sleep here");
		await page.keyboard.press("Enter");
		await expect(gameMarked(page)).toBeVisible();
		await expect(gameMeaning(page)).toHaveCount(0);
		await expect(gameAsk(page)).toHaveCount(0);
		await page.keyboard.press("Enter");
		await waitBox(page);
		await page.keyboard.press("Alt+ArrowUp");
		await expect(gameAsk(page)).toBeVisible();
		await page.getByTestId("practice-ask-no").click();
		await expect(gameMeaning(page)).toHaveText("ru: Blue dogs run.");
		await waitBox(page);
		expect(api).toMatchObject({ prepare: 0, batch: 0 });
	});
});

test("Д5: нарезка LLM посреди игры — перевод есть, дневник пишет нынешнюю фразу", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context, id) => {
		await fakeClaudeApi(context);
		await chooseProvider(context, id, "anthropic", TEST_KEY, { ask: true });
		const { page } = await openFakeYoutube(context, false, ASR_PRACTICE);
		await practiceButton(page).click();
		await expect(practiceStatus(page)).toHaveText("4 lines");
		await page.keyboard.press("Enter");
		await waitBox(page);
		await expect(gameBoxes(page)).toHaveCount(5);
		await page.keyboard.press("Alt+ArrowUp");
		await page.getByTestId("practice-ask-yes").click();
		await expect(gameMeaning(page)).toHaveText(
			"claude: So we went down there and then nobody came back.",
		);
		await expect(gameBoxes(page)).toHaveCount(5);
		await waitBox(page);
		await typed(page, "x");
		await page.keyboard.press("Enter");
		await page.keyboard.press("Enter");
		await expect
			.poll(async () =>
				(await readPeeks(context)).map(({ cueId, text, count }) => ({
					cueId,
					text,
					count,
				})),
			)
			.toEqual([
				{
					cueId: "0-9",
					text: "So we went down there and then nobody came back.",
					count: 1,
				},
			]);
	});
});

test("Д5: дневник — ошибки и Show Me, повтор — одна запись", async () => {
	test.setTimeout(120_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		await startPractice(page);
		const counts = (want: Record<string, number>) =>
			expect.poll(() => peekCounts(context)).toEqual(want);
		await answer(page, "red dogs sleep here");
		await counts({ "Red cats sleep here.": 1 });
		await waitBox(page);
		await page.keyboard.press("ControlOrMeta+Enter");
		await page.keyboard.press("Enter");
		await expect(gameMarked(page)).toBeVisible();
		await page.keyboard.press("Enter");
		await counts({ "Red cats sleep here.": 1, "Blue dogs run.": 1 });
		await answer(page, "red dogs sleep here");
		await counts({ "Red cats sleep here.": 2, "Blue dogs run.": 1 });
		await waitBox(page);
		await page.keyboard.press("Shift+ArrowUp");
		await page.keyboard.press("Space");
		await typed(page, "birds don't sing");
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("practice-verdict")).toContainText(
			"Every word",
		);
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("practice-skip")).toBeVisible();
		await page.keyboard.press("Enter");
		await answer(page, "slow fish swim");
		await expect(page.getByTestId("practice-missed")).toBeVisible();
		await page.waitForTimeout(500);
		await counts({ "Red cats sleep here.": 2, "Blue dogs run.": 1 });
		await page.keyboard.press("Enter");
		await answer(page, "blue cats run");
		await counts({ "Red cats sleep here.": 2, "Blue dogs run.": 2 });
	});
});

test("Д5: «I was right» в дневник не пишет", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, false, ASR_PRACTICE);
		await practiceButton(page).click();
		await expect(practiceStatus(page)).toHaveText("4 lines");
		await page.keyboard.press("Enter");
		await waitBox(page);
		await typed(page, "x");
		await page.keyboard.press("Enter");
		await page.getByTestId("practice-right").click();
		await expect(page.getByTestId("practice-verdict")).toHaveText(
			"Counted as right",
		);
		await page.getByTestId("practice-next").click();
		await waitBox(page);
		await page.waitForTimeout(500);
		expect(await readPeeks(context)).toEqual([]);
		await typed(page, "x");
		await page.keyboard.press("Enter");
		await page.keyboard.press("Enter");
		await expect
			.poll(() => peekCounts(context))
			.toEqual({ "and then nobody came back": 1 });
	});
});

test("Д5: фраза с ошибкой уходит в Words с клипом, EX выключен", async () => {
	test.setTimeout(90_000);
	await withBridge(
		BUILD_DIR,
		async (context, id, bridge) => {
			const { page } = await openPractice(context);
			await startPractice(page);
			await answer(page, "red dogs sleep here");
			await page.keyboard.press("Escape");
			await expect.poll(() => practiceTraces(page)).toBe(0);
			await useTone(context);
			const panel = await openEpisodePanel(context, id, "youtube:e2p");
			await expect(panel.getByTestId("peek-text")).toHaveText(
				"Red cats sleep here.",
			);
			await collectButton(panel).click();
			await page.bringToFront();
			await expect
				.poll(() => inboxFiles(bridge.dataDir), { timeout: 60_000 })
				.toHaveLength(1);
			const [name] = inboxFiles(bridge.dataDir);
			const { manifest, files } = packEntries(bridge.dataDir, name ?? "");
			expect(manifest.entries).toHaveLength(1);
			const [phrase] = manifest.entries;
			expect(phrase).toMatchObject({
				kind: "phrase",
				term: "Red cats sleep here.",
			});
			expect(JSON.stringify(phrase)).toContain("ru: Red cats sleep here.");
			const [clip] = await readAudio(context);
			expect(files[phrase?.audio?.file ?? ""]?.length).toBe(
				clip?.bytes.byteLength,
			);
			const deck = deckFullName(
				(await readDb(context, "videos", "youtube:e2p")) as never,
				true,
			);
			await expect
				.poll(async () => (await readPeeks(context))[0])
				.toMatchObject({ sentDeck: deck });
			expect(await powerMode(page)).toBe("off");
		},
		{
			snapshot: bridgeSnapshot([], "2026-11-04T10:00:00Z"),
			args: AUTOPLAY,
		},
	);
});

// Этап Д5b: попап и «+» на проверенной фразе.
const gameWord = (page: Page, i: number) =>
	practicePanel(page).locator(`.w[data-i="${i}"]`);

async function checkRed(page: Page, text = "red cats sleep here") {
	await startPractice(page);
	await expectPaused(page);
	await expect(practicePanel(page).locator(".w")).toHaveCount(0);
	await typed(page, text);
	await page.keyboard.press("Enter");
	await expect(gameMarked(page)).toBeVisible();
}

test("Д5: попап и «+» на проверенной фразе — слово в Words; ✓ убирает его", async () => {
	test.setTimeout(90_000);
	await withBridge(
		BUILD_DIR,
		async (context, _id, bridge) => {
			const { page } = await openPractice(context);
			const clicks = await pageValue<number>(page, "__videoClicks");
			await checkRed(page);
			await gameWord(page, 1).hover();
			await expect(popup(page)).toHaveAttribute(
				"data-state",
				"words",
				DICT_LOAD,
			);
			await expect(popup(page)).toHaveAttribute("data-word", "cats");
			const pop = await popup(page).boundingBox();
			const target = await gameWord(page, 1).boundingBox();
			const view = page.viewportSize();
			if (!pop || !target || !view) throw new Error("нет рамок");
			expect(pop.y).toBeGreaterThanOrEqual(0);
			expect(pop.x).toBeGreaterThanOrEqual(0);
			expect(pop.x + pop.width).toBeLessThanOrEqual(view.width);
			expect(pop.y + pop.height).toBeLessThanOrEqual(target.y);
			expect(
				Math.abs(pop.x + pop.width / 2 - target.x - target.width / 2),
			).toBeLessThan(2);

			await add(page).click();
			await expect(added(page)).toBeVisible();
			await expect
				.poll(() => inboxFiles(bridge.dataDir), { timeout: 30_000 })
				.toHaveLength(1);
			const [row] = await readWords(context);
			expect(row).toMatchObject({
				videoKey: "youtube:e2p",
				cueId: "0",
				example: "Red cats sleep here.",
				exampleTranslation: "ru: Red cats sleep here.",
			});
			const [name] = inboxFiles(bridge.dataDir);
			expect(
				packOf(bridge.dataDir, name ?? "").entries.map((e) => e.term),
			).toEqual([row?.term]);

			await added(page).click();
			await expect
				.poll(() => inboxFiles(bridge.dataDir), { timeout: 30_000 })
				.toHaveLength(2);
			expect(inboxFiles(bridge.dataDir)[1]).toMatch(/\.wordsremove$/);
			expect(await readWords(context)).toEqual([]);

			expect(await pageValue(page, "__videoClicks")).toBe(clicks);
			await page.keyboard.press("Enter");
			await waitBox(page);
			await expect(popup(page)).toHaveCount(0);
			expect(await pageValue(page, "__siteKeys")).toEqual([]);
		},
		{ snapshot: bridgeSnapshot([], "2026-11-04T10:00:00Z") },
	);
});

test("Д5: протяжка по словам — попап словосочетания; ✕ объяснение не открывает", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		await checkRed(page, "red dogs sleep here");
		const from = await gameWord(page, 0).boundingBox();
		const to = await gameWord(page, 1).boundingBox();
		if (!from || !to) throw new Error("нет слов");
		await page.mouse.move(from.x + from.width / 2, from.y + 15);
		await page.mouse.down();
		await page.mouse.move(to.x + to.width / 2, to.y + 15, { steps: 5 });
		await page.mouse.up();
		await expect(popup(page)).toHaveAttribute("data-word", "Red cats");
		await page.mouse.move(5, 5);
		await expect(popup(page)).toHaveCount(0);
		await gameWord(page, 1).hover();
		await gameWord(page, 1).getByTestId("practice-mute-word").click();
		await expect(page.getByTestId("practice-verdict")).toHaveText("Every word");
		await expect(page.getByTestId("explanation")).toHaveCount(0);
	});
});

test("Д5: клик по слову — объяснение и чат, Esc закрывает чат, а не игру", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context, { idioms: () => [] });
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { page } = await openPractice(context);
		await checkRed(page);
		await gameWord(page, 1).hover();
		await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
		await gameWord(page, 1).locator(".text").click();
		const text = page.getByTestId("explanation-text");
		await expect(text).toContainText("Объяснение (cats)");
		await expect(text).toHaveAttribute("data-askable", /./, {
			timeout: 15_000,
		});
		expect(api).toMatchObject({ explain: 1 });
		const pop = await popup(page).boundingBox();
		expect(pop?.y).toBeGreaterThanOrEqual(0);
		await text.click();
		const input = page.getByTestId("chat-input");
		await expect(input).toBeFocused();
		await page.keyboard.type("k m f");
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("chat-answer")).toContainText("k m f", {
			timeout: 15_000,
		});
		await expect(gameMarked(page)).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(input).toHaveCount(0);
		expect(await practiceTraces(page)).toBe(4);
		await page.keyboard.press("Enter");
		await waitBox(page);
		await expect(popup(page)).toHaveCount(0);
		expect(await pageValue(page, "__siteKeys")).toEqual([]);
		expect(await pageValue(page, "__siteKeyups")).toEqual([]);
	});
});

test("Д5: попап у края окна не обрезан, в низком окне — над видео", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, false, ASR_PRACTICE);
		await page.setViewportSize({ width: 360, height: 600 });
		await practiceButton(page).click();
		await expect(practiceStatus(page)).toHaveText("4 lines");
		await page.keyboard.press("Enter");
		await waitBox(page);
		await typed(page, "so we went down there");
		await page.keyboard.press("Enter");
		await expect(gameMarked(page)).toBeVisible();
		for (const i of [0, 1, 2, 3, 4]) {
			await gameWord(page, i).hover();
			await expect(popup(page)).not.toHaveAttribute(
				"data-state",
				"loading",
				DICT_LOAD,
			);
			await gameWord(page, i).locator(".text").click();
			await expect(page.getByTestId("explanation")).toBeVisible();
			const box = await popup(page).boundingBox();
			if (!box) throw new Error("нет попапа");
			expect(box.x).toBeGreaterThanOrEqual(0);
			expect(box.x + box.width).toBeLessThanOrEqual(360);
			expect(box.y).toBeGreaterThanOrEqual(0);
			// Попап поверх видео и панели: сверху ничего не лежит.
			expect(
				await popup(page).evaluate((el) => {
					const { x, y, width } = el.getBoundingClientRect();
					const root = el.getRootNode() as ShadowRoot;
					return el.contains(root.elementFromPoint(x + width / 2, y + 4));
				}),
			).toBe(true);
			await page.mouse.move(5, 5);
			await expect(popup(page)).toHaveCount(0);
		}
	});
});

test("Д5: попап субтитров после игры — как раньше", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeYoutube(context, true, PRACTICE);
		await setPower(page, true, "always");
		await checkRed(page);
		await gameWord(page, 1).hover();
		await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
		await page.mouse.move(5, 5);
		await page.keyboard.press("Escape");
		await expect.poll(() => practiceTraces(page)).toBe(0);
		await setTime(page, 6000);
		await expect(cueText(page)).toHaveText("Blue dogs run.");
		await word(page, "dogs").hover();
		await expect(popup(page)).toHaveAttribute("data-state", "words", DICT_LOAD);
		const pop = await popup(page).boundingBox();
		const target = await word(page, "dogs").boundingBox();
		if (!pop || !target) throw new Error("нет рамок");
		expect(pop.y + pop.height).toBeLessThanOrEqual(target.y);
		expect(
			Math.abs(pop.x + pop.width / 2 - target.x - target.width / 2),
		).toBeLessThan(2);
		await add(page).click();
		await expect(added(page)).toBeVisible();
		await expect(savedWords(page)).toHaveText(["dogs"]);
	});
});

// Этап Д6: ИИ в игре — «Explain my mistakes» и вопрос о проверенной фразе.
const gameChat = (page: Page) => page.getByTestId("practice-chat");
const chatAnswer = (page: Page) => page.getByTestId("chat-answer");
const chatInput = (page: Page) => page.getByTestId("chat-input");
const ANSWER = { timeout: 15_000 };

/** Пункты меню «⋯»; меню остаётся закрытым. */
async function moreItems(page: Page) {
	await page.getByTestId("practice-help").click();
	const menu = page.getByTestId("practice-menu");
	await expect(menu).toBeVisible();
	const items = await menu.locator("button span").allTextContents();
	await page.keyboard.press("Escape");
	await expect(menu).toHaveCount(0);
	return items;
}

/** Запросы чата игры: текст и системный промпт. */
const chatRequests = (api: { texts: string[]; systems: string[] }) =>
	api.texts
		.map((text, i) => ({ text, system: api.systems[i] ?? "" }))
		.filter(({ text }) => text.includes("Conversation:\n"));

test("Д6: без ключа ИИ в игре нет", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openPractice(context);
		await checkRed(page, "red dogs sleep here");
		expect(await moreItems(page)).toEqual(["Slower", "Skip line"]);
		await page.keyboard.press("Alt+ArrowUp");
		await page.keyboard.press("Alt+ArrowDown");
		await page.waitForTimeout(300);
		await expect(gameChat(page)).toHaveCount(0);
		await expect(gameMarked(page)).toBeVisible();
	});
});

test("Д6: Claude — объяснение ошибок и чат с одной клавиатуры", async () => {
	test.setTimeout(90_000);
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context, { idioms: () => [] });
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { page } = await openPractice(context);
		await checkRed(page, "red dogs sleep here");
		await page.keyboard.press("Alt+ArrowUp");
		await expect(page.getByTestId("chat-question")).toHaveText(
			"Explain my mistakes",
		);
		await expect(chatAnswer(page)).toContainText(
			"Ответ: Explain my mistakes",
			ANSWER,
		);
		expect(api.chat).toBe(1);
		const [first] = chatRequests(api);
		expect(first?.text).toContain("expected “cats”, typed “dogs”");
		expect(first?.text).toContain("Line:\nRed cats sleep here.");
		expect(first?.system).toContain("trains listening");
		// Объяснение одно.
		await page.keyboard.press("Alt+ArrowUp");
		await page.waitForTimeout(300);
		expect(api.chat).toBe(1);
		await page.keyboard.press("Alt+ArrowDown");
		await expect(chatInput(page)).toBeFocused();
		await page.keyboard.type("k m f");
		await page.keyboard.press("Enter");
		await expect(chatAnswer(page).nth(1)).toContainText("Ответ: k m f", ANSWER);
		expect(api.chat).toBe(2);
		expect(chatRequests(api)[1]?.text).toContain(
			"You: Ответ: Explain my mistakes",
		);
		await expect(gameMarked(page)).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(chatInput(page)).toHaveCount(0);
		expect(await practiceTraces(page)).toBe(4);
		await page.keyboard.press("Enter");
		await waitBox(page);
		await expect(gameChat(page)).toHaveCount(0);
		expect(await pageValue(page, "__siteKeys")).toEqual([]);
		expect(await pageValue(page, "__siteKeyups")).toEqual([]);
		await expect
			.poll(
				async () =>
					(await readUsage(context, "youtube:e2p")).filter(
						(row) => row.kind === "chat",
					).length,
			)
			.toBe(2);
		const rows = (await readUsage(context, "youtube:e2p")).filter(
			(row) => row.kind === "chat",
		);
		for (const row of rows) expect(Number(row.tokensIn)).toBeGreaterThan(0);
	});
});

test("Д6: Gemini — объяснение из меню", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeGeminiApi(context, { idioms: () => [] });
		await chooseProvider(context, id, "gemini", GEMINI_KEY);
		const { page } = await openPractice(context);
		const clicks = await pageValue<number>(page, "__videoClicks");
		await checkRed(page, "red dogs sleep here");
		await page.getByTestId("practice-help").click();
		await page.getByTestId("practice-explain").click();
		await expect(page.getByTestId("practice-menu")).toHaveCount(0);
		await expect(chatAnswer(page)).toContainText(
			"Ответ: Explain my mistakes",
			ANSWER,
		);
		expect(api.chat).toBe(1);
		await expectPaused(page);
		expect(await pageValue(page, "__videoClicks")).toBe(clicks);
	});
});

test("Д6: фраза без ошибок и Show me — только вопрос", async () => {
	test.setTimeout(90_000);
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context, { idioms: () => [] });
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { page } = await openPractice(context);
		await checkRed(page);
		const right = await moreItems(page);
		expect(right).not.toContain("Explain my mistakes");
		expect(right).toContain("Ask about this line");
		await page.keyboard.press("Alt+ArrowUp");
		await page.waitForTimeout(300);
		expect(api.chat).toBe(0);
		await expect(gameChat(page)).toHaveCount(0);
		await page.keyboard.press("Enter");
		await waitBox(page);
		await page.keyboard.press("ControlOrMeta+Enter");
		await page.keyboard.press("Enter");
		await expect(gameMarked(page)).toBeVisible();
		const shown = await moreItems(page);
		expect(shown).not.toContain("Explain my mistakes");
		expect(shown).toContain("Ask about this line");
		await page.keyboard.press("Alt+ArrowDown");
		await expect(chatInput(page)).toBeFocused();
		await page.keyboard.type("why");
		await page.keyboard.press("Enter");
		await expect(chatAnswer(page)).toContainText("Ответ: why", ANSWER);
		expect(chatRequests(api)[0]?.text).toContain("asked to see the answer");
	});
});

test("Д6: автосубтитры — «I was right» убирает Explain", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context, id) => {
		await fakeClaudeApi(context, { idioms: () => [] });
		// Без ответа на вопрос о цене: нарезка LLM поменяла бы строки.
		await chooseProvider(context, id, "anthropic", TEST_KEY, { ask: true });
		const { page } = await openFakeYoutube(context, false, ASR_PRACTICE);
		await practiceButton(page).click();
		await expect(practiceStatus(page)).toContainText(/\d+ lines/);
		await page.keyboard.press("Enter");
		await waitBox(page);
		await typed(page, "so we went down x");
		await page.keyboard.press("Enter");
		await expect(gameMarked(page)).toBeVisible();
		expect(await moreItems(page)).toContain("Explain my mistakes");
		await page.getByTestId("practice-right").click();
		await expect(page.getByTestId("practice-verdict")).toHaveText(
			"Counted as right",
		);
		expect(await moreItems(page)).not.toContain("Explain my mistakes");
		await page.getByTestId("practice-right").click();
		expect(await moreItems(page)).toContain("Explain my mistakes");
	});
});

test("Д6: карточка не под кнопками", async () => {
	test.setTimeout(90_000);
	await withExtension(BUILD_DIR, async (context, id) => {
		await fakeClaudeApi(context, { idioms: () => [] });
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { page } = await openPractice(context);
		const sizes = [
			{ width: 1024, height: 700, typed: "red dogs sleep here" },
			{ width: 800, height: 600, typed: "blue cats run" },
		];
		for (const [i, { typed: text, ...size }] of sizes.entries()) {
			await page.setViewportSize(size);
			if (i === 0) await checkRed(page, text);
			else {
				await page.keyboard.press("Enter");
				await waitBox(page);
				await typed(page, text);
				await page.keyboard.press("Enter");
				await expect(gameMarked(page)).toBeVisible();
			}
			await page.keyboard.press("Alt+ArrowUp");
			await expect(chatAnswer(page)).toContainText("Ответ", ANSWER);
			await page.keyboard.press("Alt+ArrowDown");
			await expect(chatInput(page)).toBeFocused();
			await expect
				.poll(async () => {
					const input = await chatInput(page).boundingBox();
					const footer = await practicePanel(page)
						.locator("footer")
						.boundingBox();
					return input && footer
						? Math.round(input.y + input.height - footer.y)
						: 1;
				})
				.toBeLessThanOrEqual(0);
			const card = await gameChat(page).boundingBox();
			expect(card?.x).toBeGreaterThanOrEqual(0);
			expect((card?.x ?? 0) + (card?.width ?? 0)).toBeLessThanOrEqual(
				size.width,
			);
			await page.keyboard.press("Escape");
			await expect(chatInput(page)).toHaveCount(0);
		}
	});
});

test("Д6: реклама посреди разговора", async () => {
	test.setTimeout(60_000);
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context, { idioms: () => [] });
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		const { page } = await openPractice(context);
		await checkRed(page, "red dogs sleep here");
		await page.keyboard.press("Alt+ArrowUp");
		await expect(chatAnswer(page)).toContainText(
			"Ответ: Explain my mistakes",
			ANSWER,
		);
		await setAd(page, true);
		await expect(page.getByTestId("practice-ad")).toBeVisible();
		await expect(gameChat(page)).toHaveCount(0);
		await setAd(page, false);
		await expect(chatAnswer(page)).toContainText("Ответ: Explain my mistakes");
		expect(api.chat).toBe(1);
		await expectPaused(page);
	});
});

// Этап М10: время Practice — в статистику Words (`time.put`, `"time"` в `hello`).
interface StoredTime {
	device?: string;
	triedAt?: number;
	days: {
		learningCode: string;
		nativeCode: string;
		day: string;
		ms: number;
		sent?: number;
	}[];
}

/** Хранилище фона: панель расширения сама сверяется с Words, а здесь нужен тихий взгляд. */
async function studyTime(context: BrowserContext, patch?: Partial<StoredTime>) {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	return worker.evaluate(async (change) => {
		const { chrome } = globalThis as unknown as {
			chrome: {
				storage: {
					local: {
						get(k: string): Promise<Record<string, StoredTime | undefined>>;
						set(v: object): Promise<void>;
					};
				};
			};
		};
		const key = "words-ex:study-time";
		const now = (await chrome.storage.local.get(key))[key];
		if (change && now)
			await chrome.storage.local.set({ [key]: { ...now, ...change } });
		return now;
	}, patch);
}

async function storedValue(context: BrowserContext, key: string) {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	return worker.evaluate(async (name) => {
		const { chrome } = globalThis as unknown as {
			chrome: {
				storage: {
					local: { get(k: string): Promise<Record<string, unknown>> };
				};
			};
		};
		return (await chrome.storage.local.get(name))[name];
	}, key);
}

const timeFiles = (dataDir: string) =>
	inboxFiles(dataDir).filter((name) => name.endsWith(".wordstime"));
const readTime = (dataDir: string, name: string) =>
	JSON.parse(readFileSync(join(dataDir, "Inbox", name), "utf8")) as {
		v: number;
		device: string;
		items: {
			learningCode: string;
			nativeCode: string;
			day: string;
			seconds: number;
		}[];
	};
const features = (dataDir: string, list: string[]) =>
	writeFileSync(join(dataDir, "features.json"), JSON.stringify(list));
const today = () => {
	const d = new Date();
	const two = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

test('М10: время ответов уходит в Words на выходе из игры; Words без "time" — ждёт; ничего нового — не шлём', async () => {
	test.setTimeout(90_000);
	await withBridge(
		BUILD_DIR,
		async (context, _id, bridge) => {
			features(bridge.dataDir, ["keys"]);
			const { page } = await openPractice(context);
			await startPractice(page);
			await answer(page, "red cats sleep here");
			await answer(page, "blue dogs run");
			const hellos = () => bridge.log().filter((l) => l.op === "hello").length;
			const played = hellos();
			await page.getByTestId("practice-stop").click();
			await expect.poll(() => practiceTraces(page)).toBe(0);

			// Words ещё не умеет время: выход из игры будит сверку, суммы ждут.
			await expect.poll(hellos).toBeGreaterThan(played);
			await page.waitForTimeout(500);
			const kept = await studyTime(context);
			expect(kept?.device).toMatch(/^[0-9a-f-]{36}$/);
			expect(kept?.days).toHaveLength(1);
			const day = kept?.days[0];
			expect(day).toMatchObject({
				learningCode: "en",
				nativeCode: "ru",
				day: today(),
			});
			expect(day?.ms).toBeGreaterThan(0);
			expect(day?.sent).toBeUndefined();
			expect(bridge.log().some((l) => l.op === "time.put")).toBe(false);

			// Words научился: возврат на вкладку — сверка — сумма дня в Inbox.
			features(bridge.dataDir, ["keys", "time"]);
			await returnToTab(page);
			await expect.poll(() => timeFiles(bridge.dataDir)).toHaveLength(1);
			const [name = ""] = timeFiles(bridge.dataDir);
			expect(readTime(bridge.dataDir, name)).toEqual({
				v: 1,
				device: kept?.device,
				items: [
					{
						learningCode: "en",
						nativeCode: "ru",
						day: today(),
						seconds: Math.round(day?.ms ?? 0) / 1000,
					},
				],
			});
			await expect
				.poll(async () => (await studyTime(context))?.days[0]?.sent)
				.toBe(Math.round(day?.ms ?? 0) / 1000);

			// Ничего нового: сверка идёт, время — нет, даже через минуту.
			await studyTime(context, { triedAt: Date.now() - 120_000 });
			const before = hellos();
			await returnToTab(page);
			await expect.poll(hellos).toBeGreaterThan(before);
			await page.waitForTimeout(500);
			expect(bridge.log().filter((l) => l.op === "time.put")).toHaveLength(1);
		},
		{ snapshot: bridgeSnapshot(["run"], "2026-11-04T10:00:00Z") },
	);
});

test("М10: профиля под «Meanings in» в Words нет — время всё равно уходит; сбой моста — ждёт и уходит потом", async () => {
	test.setTimeout(90_000);
	const snapshot = bridgeSnapshot(["run"], "2026-11-04T10:00:00Z");
	snapshot.profiles = [{ id: "P", learningCode: "en", nativeCode: "de" }];
	await withBridge(
		BUILD_DIR,
		async (context, _id, bridge) => {
			features(bridge.dataDir, ["time"]);
			// Посредник не может создать Inbox: на месте папки — файл.
			const inbox = join(bridge.dataDir, "Inbox");
			writeFileSync(inbox, "");
			const { page } = await openPractice(context);
			await startPractice(page);
			await answer(page, "red cats sleep here");
			await page.getByTestId("practice-stop").click();
			const puts = () => bridge.log().filter((l) => l.op === "time.put").length;
			await expect.poll(puts).toBe(1);
			await expect
				.poll(async () => (await studyTime(context))?.triedAt)
				.toBeGreaterThan(0);
			const kept = await studyTime(context);
			expect(kept?.days[0]?.sent).toBeUndefined();
			expect(await storedValue(context, "words-ex:bridge")).toMatchObject({
				link: "error",
				code: "no-profile",
			});

			// Посредник ожил; минута прошла — то же время уходит.
			await rm(inbox);
			await studyTime(context, { triedAt: Date.now() - 120_000 });
			await returnToTab(page);
			await expect.poll(() => timeFiles(bridge.dataDir)).toHaveLength(1);
			const [name = ""] = timeFiles(bridge.dataDir);
			expect(readTime(bridge.dataDir, name).items).toEqual([
				expect.objectContaining({
					day: today(),
					seconds: Math.round(kept?.days[0]?.ms ?? 0) / 1000,
				}),
			]);
		},
		{ snapshot },
	);
});

// Блок Я, этап Я2a: язык видео на YouTube и в панели (F17). Двойники `e2ya-*` — в youtube-page.html.
const LEARNING = "words-ex:learning";
const videoLang = (panel: Page) => panel.getByTestId("video-lang");
const pickVideoLang = async (panel: Page, code: string) => {
	await videoLang(panel).click();
	await panel.getByTestId(`video-lang-${code}`).click();
};
const deReady = (id: string) => `5 фраз для ${id} (youtube:${id}:de.human)`;
const enReady = (id: string) => `5 фраз для ${id} (youtube:${id}:en.human)`;

async function peekCue(page: Page, text: string) {
	await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
	await setTime(page, 2500);
	await page.keyboard.press("ArrowLeft");
	await expect(cueText(page)).toHaveText(text);
}

test("Я2a: немецкий ролик сам открывается с немецкими субтитрами", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await storeSettings(context, { [LEARNING]: ["de", "en"] });
		const { page, logs } = await openFakeYoutube(context, true, {
			id: "e2ya-de",
			ready: deReady("e2ya-de"),
		});
		await peekCue(page, "Erste Zeile.");
		const panel = await openEpisodePanel(context, id, "youtube:e2ya-de");
		await expect(panel.getByTestId("episode-subtitles")).toHaveText(
			"5 lines, de.human",
		);
		await expect(videoLang(panel)).toHaveText("Auto (German)");
		// Английские ролики — как раньше: тот же профиль, обычное видео.
		await page.evaluate(() =>
			(window as unknown as { __navigate(id: string): void }).__navigate("e2e"),
		);
		await expect.poll(() => logs.join("\n")).toContain(enReady("e2e"));
		await peekCue(page, "First line.");
	});
});

test("Я2a: язык меняется в панели и помнится после перезагрузки; «Авто» возвращает", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await storeSettings(context, { [LEARNING]: ["de", "en"] });
		// Дорожки en и de, звук не узнать: первый изучаемый по каталогу — немецкий.
		const { page, logs } = await openFakeYoutube(context, true, {
			id: "e2ya-mix",
			ready: deReady("e2ya-mix"),
		});
		const panel = await openEpisodePanel(context, id, "youtube:e2ya-mix");
		await expect(videoLang(panel)).toHaveText("Auto (German)");
		await pickVideoLang(panel, "en");
		await expect(videoLang(panel)).toHaveText("English");
		logs.length = 0;
		await expect.poll(() => logs.join("\n")).toContain(enReady("e2ya-mix"));
		await peekCue(page, "First line.");
		await waitStored(panel, {
			"words-ex:video-langs": {
				"youtube:e2ya-mix": { lang: "en", at: expect.any(Number) },
			},
		});

		logs.length = 0;
		await page.reload();
		await expect.poll(() => logs.join("\n")).toContain(enReady("e2ya-mix"));
		await peekCue(page, "First line.");
		await expect(videoLang(panel)).toHaveText("English");
		await videoLang(panel).click();
		await expect(panel.getByTestId("video-lang-en")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await panel.getByTestId("video-lang-auto").click();
		await expect(videoLang(panel)).toHaveText("Auto (German)");
		await expect.poll(() => logs.join("\n")).toContain(deReady("e2ya-mix"));
		await peekCue(page, "Erste Zeile.");
	});
});

test("Я2a: смена озвучки посреди видео — дорожка на новом языке; подсказка об оригинале", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await storeSettings(context, { [LEARNING]: ["de", "en"] });
		const { page, logs } = await openFakeYoutube(context, true, {
			id: "e2ya-dub",
			ready: enReady("e2ya-dub"),
		});
		// Звучит автодубляж на английском, оригинал — немецкий: подсказка в панели.
		const panel = await openEpisodePanel(context, id, "youtube:e2ya-dub");
		await expect(videoLang(panel)).toHaveText("Auto (English)");
		await expect(panel.getByTestId("video-lang-original")).toHaveText(
			"Original audio is available (German) — switch to it in the player settings",
		);
		logs.length = 0;
		await page.evaluate(() =>
			(window as unknown as { __setAudio(l: string): void }).__setAudio("de"),
		);
		await expect.poll(() => logs.join("\n")).toContain(deReady("e2ya-dub"));
		await peekCue(page, "Erste Zeile.");
		await expect(videoLang(panel)).toHaveText("Auto (German)");
		await expect(panel.getByTestId("video-lang-original")).toHaveCount(0);
	});
});

test("Я10a Н1, Н2: звучит дубляж без дорожки — оба сообщения в плеере; смена озвучки — без «субтитров нет»", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await storeSettings(context, { [LEARNING]: ["de", "en"] });
		// Все вспышки кнопки Words EX по порядку: сообщение могло пропасть, перебитое другим.
		await context.addInitScript(() => {
			const seen: string[] = [];
			(window as unknown as { __flashes: string[] }).__flashes = seen;
			const watch = () => {
				const root = document.querySelector("#words-ex-controls")?.shadowRoot;
				if (!root) return void setTimeout(watch, 50);
				new MutationObserver(() => {
					const text = root.querySelector("[data-testid=flash]")?.textContent;
					if (text && seen.at(-1) !== text) seen.push(text);
				}).observe(root, {
					subtree: true,
					childList: true,
					characterData: true,
				});
			};
			watch();
		});
		const { page, logs } = await openFakeYoutube(context, true, {
			id: "e2ya-dubde",
			ready: "нет подходящих субтитров для e2ya-dubde",
		});
		const flashes = () =>
			page.evaluate(
				() => (window as unknown as { __flashes: string[] }).__flashes,
			);
		const MISSING =
			"Words EX: no subtitles in your languages — pick the video language in the Words EX panel";
		const HINT =
			"Words EX: Original audio is available (German) — switch to it in the player settings";
		await expect
			.poll(flashes, { timeout: 15_000 })
			.toEqual(expect.arrayContaining([MISSING, HINT]));

		logs.length = 0;
		await page.evaluate(() =>
			(window as unknown as { __setAudio(l: string): void }).__setAudio("de"),
		);
		await expect.poll(() => logs.join("\n")).toContain(deReady("e2ya-dubde"));
		await peekCue(page, "Erste Zeile.");
		expect(await flashes()).not.toContain("Words EX: no subtitles");
	});
});

test("Я2a: звучит не изучаемый язык — «нет субтитров на ваших языках», выбор в панели открывает их", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, logs } = await openFakeYoutube(context, true, {
			id: "e2ya-de",
			ready: "нет подходящих субтитров для e2ya-de",
		});
		await expect(
			page.locator("#words-ex-controls").getByTestId("flash"),
		).toHaveText(
			"Words EX: no subtitles in your languages — pick the video language in the Words EX panel",
		);
		await expect(practiceButton(page)).toHaveCount(0);
		const panel = await openEpisodePanel(context, id, "youtube:e2ya-de");
		await expect(panel.getByTestId("episode-subtitles")).toHaveText(
			"no subtitles in your languages — pick the video language in the Words EX panel",
		);
		await expect(videoLang(panel)).toHaveText("Auto (none)");
		await pickVideoLang(panel, "de");
		await expect.poll(() => logs.join("\n")).toContain(deReady("e2ya-de"));
		await peekCue(page, "Erste Zeile.");
		await expect(practiceButton(page)).toBeVisible();
	});
});

// Я3: Chrome переводит пару «язык дорожки → язык значений». Подделка переводит строку в `<to>: строка`.
const DE_TRACK = "youtube:e2ya-de:de.human";

async function peekGerman(page: Page) {
	await setTime(page, 8500);
	await page.keyboard.press("ArrowLeft");
	await expect(cueText(page)).toHaveText("Was ist das?");
	await page.keyboard.press("ArrowUp");
}

test("Я3, Я6: немецкий ролик без ключа переводится на русский; попап — по словарю de, с «+»", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const dict = await workerLogs(context);
		await storeSettings(context, { [LEARNING]: ["de"] });
		const { page } = await openFakeYoutube(context, true, {
			id: "e2ya-de",
			ready: deReady("e2ya-de"),
		});
		await page.waitForTimeout(3000);
		const panel = await openEpisodePanel(context, id, "youtube:e2ya-de");
		await expect(panel.getByTestId("episode-translation")).toHaveText(
			"Chrome: 5 of 5 — done",
		);
		await peekGerman(page);
		await expect(ruText(page)).toHaveText("ru: Was ist das?");
		const row = await readDb(
			context,
			"translations",
			`${DE_TRACK}:chrome:de-ru:1`,
		);
		expect(Object.keys(row?.byCue ?? {})).toHaveLength(5);
		// Словарь немецкого загружен (Я6): перевод — словарный, не строка Chrome и не английское «was»;
		// «+» — без ключа, начальную форму даёт словарь. Строку Chrome без словаря проверяет «Я6a:».
		await waitDict(dict);
		await word(page, "Was").hover();
		await expect(popup(page)).toContainText("что");
		await expect(popup(page)).not.toContainText("ru: Was");
		await expect(popup(page).getByTestId("word-add")).toBeVisible();
		// Объяснение — на паре de (Я4b); без ключа — «нужен ключ».
		await word(page, "Was").click();
		await expect(explanation(page)).toHaveText("key needed");
	});
});

test("Я3, Я6: значения по-английски — немецкий ролик переводится de→en, попап — английское значение словаря", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const dict = await workerLogs(context);
		await storeSettings(context, {
			[LEARNING]: ["de"],
			"words-ex:meanings": "en",
		});
		const { page } = await openFakeYoutube(context, true, {
			id: "e2ya-de",
			ready: deReady("e2ya-de"),
		});
		const panel = await openEpisodePanel(context, id, "youtube:e2ya-de");
		await expect(panel.getByTestId("episode-translation")).toHaveText(
			"Chrome: 5 of 5 — done",
		);
		await peekGerman(page);
		await expect(ruText(page)).toHaveText("en: Was ist das?");
		const row = await readDb(
			context,
			"translations",
			`${DE_TRACK}:chrome:de-en:1`,
		);
		expect(Object.keys(row?.byCue ?? {})).toHaveLength(5);
		await waitDict(dict);
		await word(page, "Was").hover();
		await expect(popup(page)).toContainText("what");
		await expect(popup(page)).not.toContainText("en: Was");
	});
});

test("Э32: включение кликом на немецком ролике качает пакет de→ru, а не английский", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await storeSettings(context, { [LEARNING]: ["de"] });
		await fakeTranslator(context, "downloadable");
		const { page, logs } = await openFakeYoutube(context, true, {
			id: "e2ya-de",
			ready: deReady("e2ya-de"),
		});
		await expect.poll(() => translatedLines(page)).toBe(5);
		const installed = logs.filter((line) => line.includes("пакет скачан"));
		expect(installed).toHaveLength(1);
		expect(installed[0]).toContain("de-ru");
	});
});

test("Я3: пакета нет — плашка называет пару и размер; «Download» качает, потом перевод", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await storeSettings(context, { [LEARNING]: ["de"] });
		await fakeTranslator(context, "downloadable");
		const { page } = await openFakeYoutube(context, false, {
			id: "e2ya-de",
			ready: deReady("e2ya-de"),
		});
		// Включено с прошлого раза: клика на этой странице не было — сам пакет не качается.
		await storePower(context, { on: true, mode: "hear" });
		await page.reload();
		await expect(page.getByTestId("download-text")).toHaveText(
			"Translation German → Russian: Chrome language packs needed, ~160 MB",
		);
		expect(await translatedLines(page)).toBe(0);
		await page.getByTestId("download-start").click();
		await expect(page.getByTestId("download")).toContainText(
			"Translation German → Russian",
		);
		await expect.poll(() => translatedLines(page)).toBe(5);
		await peekGerman(page);
		await expect(ruText(page)).toHaveText("ru: Was ist das?");
	});
});

test("Я3: Chrome не переводит пару — честно «нужен ключ», в кэше ничего", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await storeSettings(context, { [LEARNING]: ["de"] });
		await context.addInitScript(() =>
			localStorage.setItem("words-ex:fake-translator-de-ru", "unsupported"),
		);
		const { page } = await openFakeYoutube(context, true, {
			id: "e2ya-de",
			ready: deReady("e2ya-de"),
		});
		await expect
			.poll(() => translatorStatus(page))
			.toBe(
				"Translation: Chrome doesn’t translate German → Russian — Gemini key needed in Settings",
			);
		const panel = await openEpisodePanel(context, id, "youtube:e2ya-de");
		await expect(panel.getByTestId("episode-translation")).toHaveText(
			"Chrome doesn’t translate German → Russian — Gemini key needed in the Settings tab",
		);
		expect(await translatedLines(page)).toBe(0);
		const rows = await readAll(context, "translations");
		expect(
			rows.filter((r) => String(r.key).startsWith("youtube:e2ya-de")),
		).toEqual([]);
	});
});

// Я4a: облачный переводит реплики на любой паре сам — шаблоном пары, свой ключ кэша с языком значений.
const GEMINI_DE = `${DE_TRACK}:gemini:gemini-3.5-flash-lite:1:ru`;
const geminiDeCues = async (context: BrowserContext) =>
	((await readDb(context, "translations", GEMINI_DE))?.byCue ?? {}) as Record<
		string,
		CueRow
	>;

test("Я4a: ключ Gemini, немецкий ролик — переводит Gemini de→ru промптом пары", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeGeminiApi(context);
		await chooseProvider(context, id, "gemini", GEMINI_KEY);
		await storeSettings(context, { [LEARNING]: ["de"] });
		const { page, logs } = await openFakeYoutube(context, true, {
			id: "e2ya-de",
			ready: deReady("e2ya-de"),
		});
		await expect
			.poll(() => translatorStatus(page))
			.toBe("Translation: Gemini 3.5 Flash-Lite");
		// Счётчик строк на странице — у подделки Chrome; облачный виден по логу перевода.
		await expect
			.poll(() => logs.join("\n"))
			.toContain(`перевод ${DE_TRACK}: из кэша 0, переведено 5`);
		await peekGerman(page);
		await expect(ruText(page)).toHaveText("gemini: Was ist das?");
		expect(api.prepare).toBe(1);
		expect(api.batch).toBe(1);
		// Промпты — шаблон пары: немецкий → русский, а не английский оригинал.
		expect(api.systems.length).toBe(2);
		for (const system of api.systems) {
			expect(system).toContain("German");
			expect(system).toContain("Russian");
			expect(system).not.toContain("English");
		}
		const rows = await readAll(context, "translations");
		expect(
			rows
				.map((r) => String(r.key))
				.filter((k) => k.startsWith("youtube:e2ya-de")),
		).toEqual([GEMINI_DE]);
		// Идиома пачки ложится на немецкие слова.
		expect((await geminiDeCues(context))["2"]?.idioms).toEqual([
			expect.objectContaining({ expr: "Was ist" }),
		]);
		const panel = await openEpisodePanel(context, id, "youtube:e2ya-de");
		await expect(panel.getByTestId("episode-translation")).toHaveText(
			"Gemini 3.5 Flash-Lite: 5 of 5 — done",
		);
	});
});

test("Я4a: испанский ролик, Meanings in English — Gemini es→en, свой ключ", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeGeminiApi(context);
		await chooseProvider(context, id, "gemini", GEMINI_KEY);
		await storeSettings(context, {
			[LEARNING]: ["es"],
			"words-ex:meanings": "en",
		});
		const { page, logs } = await openFakeYoutube(context, true, {
			id: "e2ya-es",
			ready: "5 фраз для e2ya-es (youtube:e2ya-es:es.human)",
		});
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2ya-es:es.human: из кэша 0, переведено 5");
		await setTime(page, 8500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("¿Qué es esto?");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText("gemini: ¿Qué es esto?");
		for (const system of api.systems) {
			expect(system).toContain("Spanish");
			expect(system).toContain("English");
			expect(system).not.toContain("simple");
		}
		const rows = await readAll(context, "translations");
		expect(
			rows
				.map((r) => String(r.key))
				.filter((k) => k.startsWith("youtube:e2ya-es")),
		).toEqual(["youtube:e2ya-es:es.human:gemini:gemini-3.5-flash-lite:1:en"]);
	});
});

test("Я4a: Gemini отказал на немецкой пачке — запасной Chrome той же пары", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await fakeGeminiApi(context, { refuse: true });
		await chooseProvider(context, id, "gemini", GEMINI_KEY);
		await storeSettings(context, { [LEARNING]: ["de"] });
		const { page, logs } = await openFakeYoutube(context, true, {
			id: "e2ya-de",
			ready: deReady("e2ya-de"),
		});
		await expect
			.poll(() => logs.join("\n"))
			.toContain("из кэша 0, переведено 0, запасной 5");
		expect((await geminiDeCues(context))["2"]).toEqual({
			ru: "ru: Was ist das?",
			idioms: [],
			fallback: "refusal",
		});
		await peekGerman(page);
		await expect(page.getByTestId("fallback-tip")).toContainText(
			"refused to translate",
		);
	});
});

test("Я4a: вопрос о цене на немецком ролике; «да» — переводит Gemini", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeGeminiApi(context);
		await chooseProvider(context, id, "gemini", GEMINI_KEY, { ask: true });
		await storeSettings(context, { [LEARNING]: ["de"] });
		const { page, logs } = await openFakeYoutube(context, true, {
			id: "e2ya-de",
			ready: deReady("e2ya-de"),
		});
		const ask = page.locator("#words-ex-controls").getByTestId("confirm");
		await expect(ask).toBeVisible();
		expect(api.batch).toBe(0);
		await ask.getByTestId("confirm-yes").click();
		await expect
			.poll(() => logs.join("\n"))
			.toContain(`перевод ${DE_TRACK}: из кэша 0, переведено 5`);
		await peekGerman(page);
		await expect(ruText(page)).toHaveText("gemini: Was ist das?");
	});
});

// Я4a-2: «Meanings in» — любой из 31. Значения не на русском и не на английском: строка переводчика,
// «+» уносит её, реплики — облачным шаблоном пары. Ответы ИИ — шаблоном пары (Я4b).
test("Я4a-2: «Meanings in» — 31 язык; немецкий сохраняется, пометки «позже» нет (Я4b)", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await panel.getByRole("tab", { name: "Settings" }).click();
		await panel.getByTestId("language-row").click();
		const sheet = panel.getByTestId("language-sheet");
		await panel.getByTestId("language-meanings").click();
		await expect(sheet.getByRole("option")).toHaveCount(31);
		await panel.getByTestId("language-meanings-de").click();
		await waitStored(panel, { "words-ex:meanings": "de" });
		await expect(panel.getByTestId("language-meanings")).toHaveText("German");
		// Немецкий не изучается: реплики переводятся, подсказки о пересказе нет.
		await expect(panel.getByTestId("language-simple-note")).toHaveCount(0);
		await panel.getByTestId("language-done").click();
		await expect(panel.getByTestId("language-row")).toContainText(
			"English → German",
		);
	});
});

test("Я4a-2: французский ролик, Meanings in German — Gemini fr→de", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeGeminiApi(context);
		await chooseProvider(context, id, "gemini", GEMINI_KEY);
		await storeSettings(context, {
			[LEARNING]: ["fr"],
			"words-ex:meanings": "de",
		});
		const { page, logs } = await openFakeYoutube(context, true, {
			id: "e2ya-fr",
			ready: "5 фраз для e2ya-fr (youtube:e2ya-fr:fr.human)",
		});
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2ya-fr:fr.human: из кэша 0, переведено 5");
		await setTime(page, 8500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Qu'est-ce que c'est ?");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText("gemini: Qu'est-ce que c'est ?");
		for (const system of api.systems) {
			expect(system).toContain("French");
			expect(system).toContain("German");
			expect(system).not.toContain("Russian");
		}
		// Значения идиом — по-немецки.
		expect(
			api.systems.some((s) =>
				s.includes('"meaning" — a short explanation in German'),
			),
		).toBe(true);
		const rows = await readAll(context, "translations");
		expect(
			rows
				.map((r) => String(r.key))
				.filter((k) => k.startsWith("youtube:e2ya-fr")),
		).toEqual(["youtube:e2ya-fr:fr.human:gemini:gemini-3.5-flash-lite:1:de"]);
	});
});

test("Я4a-2, Я4b: английский ролик, Meanings in German — «+» по строке Chrome, уточнение и объяснение ИИ по-немецки", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context, { idioms: () => [] });
		await chooseProvider(context, id, "anthropic", TEST_KEY);
		await storeSettings(context, { "words-ex:meanings": "de" });
		const { page, logs } = await openFakeYoutube(context, true, WORDS_VIDEO);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод youtube:e2w:en.human: из кэша 0, переведено 5");
		// Реплики — шаблоном en → de.
		expect(api.systems.every((s) => s.includes("German"))).toBe(true);
		const translations = await readAll(context, "translations");
		expect(
			translations.map((r) => String(r.key)).filter((k) => k.endsWith(":de")),
		).toHaveLength(1);
		await peekFirst(page);
		// Русских слов словаря нет: строка Chrome en → de.
		await word(page, "ran").hover();
		await expect(popup(page)).toHaveAttribute(
			"data-state",
			"unknown",
			DICT_LOAD,
		);
		await expect(popup(page)).toContainText("de: ran");
		await expect(popup(page)).not.toContainText("бежать");
		await add(page).click();
		await expect(added(page)).toBeVisible();
		// Сохранено по строке Chrome; начальную форму и значение в сцене уточняет ИИ — по-немецки (Я4b).
		await expect
			.poll(async () => (await readWords(context))[0]?.meaning)
			.toBe("в сцене: ran");
		const [saved] = await readWords(context);
		expect(saved).toMatchObject({ lang: "de", generalMeanings: [] });
		expect(api.lookup).toBe(1);
		expect(api.systems.at(-1)).toMatch(
			/the German translation of that headword/,
		);
		// Клик — объяснение потоком, по-немецки о английской реплике.
		await word(page, "away").click();
		await expect(page.getByTestId("explanation-text")).toContainText(
			"Объяснение (away)",
			{ timeout: 4000 },
		);
		expect(api.explain).toBe(1);
		expect(api.systems.at(-1)).toMatch(/Explain in German,/);
		expect(api.systems.at(-1)).toContain("English TV episode");
	});
});

// Я4b: ответы ИИ на любой паре — значение в сцене, объяснение и чат на языке значений о реплике
// на языке дорожки. На неанглийской дорожке «+» — только с облачным: форму слова даёт ИИ.
test("Я4b: немецкий ролик с ключом — объяснение, чат и «+» на паре de→ru", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const dict = await workerLogs(context);
		// Без идиом: на дорожке со словарём попап берёт идиомы ИИ, как английский (Я6b),
		// а подделка по умолчанию делает идиомой «Was ist».
		const api = await fakeGeminiApi(context, { idioms: () => [] });
		await chooseProvider(context, id, "gemini", GEMINI_KEY);
		await storeSettings(context, { [LEARNING]: ["de"] });
		const { page, logs } = await openFakeYoutube(context, true, {
			id: "e2ya-de",
			ready: deReady("e2ya-de"),
		});
		await expect
			.poll(() => logs.join("\n"))
			.toContain(`перевод ${DE_TRACK}: из кэша 0, переведено 5`);
		await peekGerman(page);

		// Клик — объяснение по-русски о немецкой реплике.
		await word(page, "ist").click();
		await expect(page.getByTestId("explanation-text")).toHaveText(
			"Объяснение (ist): Was ist das?",
			{ timeout: 4000 },
		);
		expect(api.explain).toBe(1);
		const explainPrompt = api.systems.at(-1) ?? "";
		expect(explainPrompt).toMatch(/Explain in Russian,/);
		expect(explainPrompt).toContain("German TV episode");
		expect(explainPrompt).not.toContain("English");

		// Вопрос в чате — тоже на паре.
		// Чат открывается кликом по готовому ответу: поток должен закончиться.
		await expect(explanation(page)).toHaveAttribute("data-state", "ready");
		await page.getByTestId("explanation-text").click();
		await expect(page.getByTestId("chat-input")).toBeFocused();
		await page.keyboard.type("Warum?");
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("chat-answer")).toHaveText("Ответ: Warum?", {
			timeout: 4000,
		});
		expect(api.chat).toBe(1);
		expect(api.systems.at(-1)).toMatch(/Answer in Russian,/);
		expect(api.systems.at(-1)).toContain("German");
		await page.getByTestId("chat-input").press("Escape");

		// «+»: слово ложится по словарю de (Я6b), потом ИИ ставит начальную форму и значение в сцене.
		await waitDict(dict);
		await page.mouse.move(5, 5, { steps: 3 });
		await word(page, "Was").hover();
		await expect(popup(page)).toContainText("что");
		await add(page).click();
		await expect(added(page)).toBeVisible();
		await expect
			.poll(async () => (await readWords(context))[0]?.meaning)
			.toBe("в сцене: Was");
		const [saved] = await readWords(context);
		// Форма ИИ «base-Was» ищется в словаре de по частям через дефис, как у английского:
		// значения — обеих частей, IPA — первой статьи (Base).
		expect(saved).toMatchObject({
			learning: "de",
			term: "base-Was",
			generalMeanings: expect.arrayContaining(["что"]),
			ipa: "/ˈbaːzə/",
		});
		expect(api.lookup).toBe(1);
		expect(api.systems.at(-1)).toMatch(
			/the Russian translation of that headword/,
		);
		expect(api.systems.at(-1)).toContain("German");
	});
});

// Блок Я, этап Я6a: словарь языка видео грузится в IndexedDB при первом видео на нём (DECISIONS п. 283).
const DE_DICT_VERSION = (
	JSON.parse(readFileSync("public/dictionaries/de.meta.json", "utf8")) as {
		version: string;
	}
).version;

/** Журнал фона: строки «словарь de … загружен». */
async function workerLogs(context: BrowserContext) {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	const lines: string[] = [];
	worker.on("console", (m) => lines.push(m.text()));
	return lines;
}

const dictLoaded = (lines: readonly string[], lang: string) =>
	lines.filter((l) => l.startsWith(`[Words EX] словарь ${lang} `));

/**
 * Ждём словарь языка. В свежем профиле фон сначала ~5 с пишет английский словарь одной
 * транзакцией, словарь языка встаёт за ним.
 */
const waitDict = (lines: readonly string[], lang = "de") =>
	expect
		.poll(() => dictLoaded(lines, lang).length, { timeout: 15_000 })
		.toBe(1);

/** Корзин словаря языка в `langLemmas`: `getAll` всех статей тяжёл, считаем по ключам. */
async function langRows(context: BrowserContext, lang: string) {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	return worker.evaluate(
		(code) =>
			new Promise<number>((done, fail) => {
				const open = indexedDB.open("words-ex");
				open.onerror = () => fail(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const count = db
						.transaction("langLemmas")
						.objectStore("langLemmas")
						.count(IDBKeyRange.bound([code], [code, []]));
					count.onerror = () => fail(count.error);
					count.onsuccess = () => {
						db.close();
						done(count.result);
					};
				};
			}),
		lang,
	);
}

test("Я6a: немецкий ролик сам грузит словарь de; повтор не грузит; сняли немецкий — словарь удалён", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const logs = await workerLogs(context);
		await storeSettings(context, { [LEARNING]: ["en", "de"] });
		const { page } = await openFakeYoutube(context, true, {
			id: "e2ya-de",
			ready: deReady("e2ya-de"),
		});
		await expect
			.poll(() => dictLoaded(logs, "de").join("\n"), { timeout: 30_000 })
			.toMatch(/^\[Words EX\] словарь de \w+ загружен за \d+ мс$/);
		expect(await readDb(context, "meta", "dictionary:de")).toMatchObject({
			version: DE_DICT_VERSION,
		});
		// Корзины статей (4 096 на язык): у немецкого заполнены почти все.
		expect(await langRows(context, "de")).toBeGreaterThan(4_000);
		// Готов — строк прогресса нет ни в попапе, ни в «Серии».
		const panel = await openEpisodePanel(context, id, "youtube:e2ya-de");
		await expect(panel.getByTestId("episode-subtitles")).toBeVisible();
		await expect(panel.getByTestId("episode-dictionary")).toHaveCount(0);
		await peekGerman(page);
		await word(page, "Was").hover();
		await expect(popup(page)).toBeVisible();
		await expect(popup(page).getByTestId("dict-progress")).toHaveCount(0);
		// Тот же ролик ещё раз — словарь уже в базе.
		await page.reload();
		await setPower(page, true);
		await peekGerman(page);
		await word(page, "Was").hover();
		await expect(popup(page)).toBeVisible();
		expect(dictLoaded(logs, "de")).toHaveLength(1);
		// Английский словарь на месте.
		expect(await readDb(context, "meta", "dictionary")).not.toBeNull();
		// Немецкий сняли — словаря в базе нет.
		await storeSettings(context, { [LEARNING]: ["en"] });
		await expect.poll(() => langRows(context, "de")).toBe(0);
		expect(await readDb(context, "meta", "dictionary:de")).toBeNull();
	});
});

test("Э32: немецкий не среди изучаемых, но выбран в панели — словарь грузится, в попапе перевод", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const logs = await workerLogs(context);
		const { page, logs: pageLogs } = await openFakeYoutube(context, true, {
			id: "e2ya-de",
			ready: "нет подходящих субтитров для e2ya-de",
		});
		// Язык никто не выбирал — словаря нет; выбор в панели открывает и субтитры, и словарь.
		expect(await langRows(context, "de")).toBe(0);
		const panel = await openEpisodePanel(context, id, "youtube:e2ya-de");
		await pickVideoLang(panel, "de");
		await expect.poll(() => pageLogs.join("\n")).toContain(deReady("e2ya-de"));
		await peekGerman(page);
		await word(page, "Was").hover();
		await waitDict(logs);
		await expect(popup(page)).toContainText("что");
		await expect(popup(page)).not.toContainText("ru: Was");
		expect(await langRows(context, "de")).toBeGreaterThan(0);
	});
});

// Замер (Я6a): сколько грузятся словари de, fi, tr. `DICT_TIMING=1 npx playwright test -g "Я6a: замер"`.
test("Я6a: замер загрузки словарей", async () => {
	test.skip(!process.env.DICT_TIMING, "только по DICT_TIMING=1");
	test.setTimeout(600_000);
	await withExtension(BUILD_DIR, async (context, id) => {
		const logs = await workerLogs(context);
		const langs = ["de", "fi", "tr"];
		await storeSettings(context, { [LEARNING]: ["en", ...langs] });
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		for (const lang of langs) {
			await panel.evaluate(
				(code) =>
					(
						globalThis as unknown as {
							chrome: { runtime: { sendMessage(m: object): Promise<unknown> } };
						}
					).chrome.runtime.sendMessage({
						channel: "words-ex:db",
						op: "ensureDict",
						lang: code,
					}),
				lang,
			);
			await expect
				.poll(() => dictLoaded(logs, lang).length, { timeout: 300_000 })
				.toBe(1);
			console.log(dictLoaded(logs, lang)[0]);
		}
	});
});

// Блок Я, этап Я6b — критерий Я6: попап немецкого ролика без ключа и без сети — по словарю языка.
/** Немецкий ролик с готовым словарём `de`: изучаемый немецкий, журнал фона ждёт загрузку. */
async function openGermanWithDict(
	context: BrowserContext,
	extra: Record<string, unknown> = {},
) {
	const logs = await workerLogs(context);
	await storeSettings(context, { [LEARNING]: ["de"], ...extra });
	const opened = await openFakeYoutube(context, true, {
		id: "e2ya-de",
		ready: deReady("e2ya-de"),
	});
	await waitDict(logs);
	return opened;
}

const lemmaLine = (page: Page) => popup(page).getByTestId("word-lemma");

test("Я6: немецкий ролик без ключа и без сети — попап: начальная форма с родом и значение; «+» уносит слово с IPA", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openGermanWithDict(context);
		const panel = await openEpisodePanel(context, id, "youtube:e2ya-de");
		await expect(panel.getByTestId("episode-translation")).toHaveText(
			"Chrome: 5 of 5 — done",
		);
		await panel.close();
		// Сеть выключена: всё, что дальше, — из IndexedDB расширения.
		const online: string[] = [];
		context.on("request", (req) => {
			if (!req.url().startsWith("chrome-extension://")) online.push(req.url());
		});
		await context.setOffline(true);

		await peekCue(page, "Erste Zeile.");
		await word(page, "Zeile").hover();
		await expect(lemmaLine(page)).toHaveText("die Zeile");
		await expect(popup(page)).toContainText("строка");
		// Строки Chrome (подделка пишет `ru: …`) нет: перевод — словарный.
		await expect(popup(page)).not.toContainText("ru: Zeile");
		await expect(popup(page).getByTestId("dict-progress")).toHaveCount(0);

		// «+» без ключа: начальная форма, род в лемме не нужен, IPA — из словаря.
		await add(page).click();
		await expect(added(page)).toBeVisible();
		await expect.poll(async () => (await readWords(context)).length).toBe(1);
		const [saved] = await readWords(context);
		expect(saved).toMatchObject({
			term: "Zeile",
			lemmas: ["zeile"],
			ipa: "/ˈt͡saɪ̯lə/",
			learning: "de",
			generalMeanings: ["строка", "строчка", "строфа"],
		});

		await page.mouse.move(5, 5, { steps: 3 });
		await peekGerman(page);
		await word(page, "ist").hover();
		await expect(lemmaLine(page)).toHaveText("sein");
		await expect(popup(page)).toContainText("быть");
		await expect(add(page)).toBeVisible();
		// Служебное слово — свой перевод, без строки леммы.
		await page.mouse.move(5, 5, { steps: 3 });
		await word(page, "Was").hover();
		await expect(popup(page)).toContainText("что");
		await expect(lemmaLine(page)).toHaveCount(0);

		expect(online).toEqual([]);
		await context.setOffline(false);
	});
});

test("Я6: Meanings in English — английское значение из словаря; French — строка переводчика и начальная форма", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openGermanWithDict(context, {
			"words-ex:meanings": "en",
		});
		await peekCue(page, "Erste Zeile.");
		await word(page, "Zeile").hover();
		await expect(lemmaLine(page)).toHaveText("die Zeile");
		await expect(popup(page)).toContainText("in a text or table");
		await expect(popup(page)).not.toContainText("en: Zeile");

		await storeSettings(context, { "words-ex:meanings": "fr" });
		await page.mouse.move(5, 5, { steps: 3 });
		await word(page, "Zeile").hover();
		await expect(popup(page)).toContainText("fr: Zeile");
		await expect(lemmaLine(page)).toHaveText("die Zeile");
	});
});

// Блок Я, этап Я7a: слова и время немецкого ролика уходят в Words в профиль своей пары.
const profilesOf = (dataDir: string, name: string) => {
	const files = unzipSync(
		new Uint8Array(readFileSync(join(dataDir, "Inbox", name))),
	);
	return (
		JSON.parse(new TextDecoder().decode(files["words.json"])) as {
			profiles: { name: string; learningCode: string; nativeCode: string }[];
		}
	).profiles.map(({ name, learningCode, nativeCode }) => ({
		name,
		learningCode,
		nativeCode,
	}));
};
const GERMAN_PROFILE = { name: "German", learningCode: "de", nativeCode: "ru" };

test("Я7a: немецкий ролик — «+» уходит в Words профилем German de → ru, ✓ — remove с de", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, _id, bridge) => {
			const { page } = await openGermanWithDict(context);
			await peekCue(page, "Erste Zeile.");
			await saveWord(page, "Zeile");
			await expect
				.poll(() => inboxFiles(bridge.dataDir), { timeout: 30_000 })
				.toHaveLength(1);
			const [first] = inboxFiles(bridge.dataDir);
			expect(profilesOf(bridge.dataDir, first ?? "")).toEqual([GERMAN_PROFILE]);
			await expect
				.poll(async () => (await readWords(context))[0]?.sentTerm)
				.toBe("Zeile");

			await added(page).click();
			await expect
				.poll(() => inboxFiles(bridge.dataDir), { timeout: 30_000 })
				.toHaveLength(2);
			const second = inboxFiles(bridge.dataDir)[1] ?? "";
			expect(second).toMatch(/\.wordsremove$/);
			const body = JSON.parse(
				readFileSync(join(bridge.dataDir, "Inbox", second), "utf8"),
			) as {
				items: { learningCode: string; nativeCode: string; term: string }[];
			};
			expect(body.items).toMatchObject([
				{ learningCode: "de", nativeCode: "ru", term: "Zeile" },
			]);
		},
		{ snapshot: bridgeSnapshot([], "2026-11-04T10:00:00Z") },
	);
});

test("Я7a: «Собрать аудио» на немецком ролике — пакет с клипом слова и фразой тоже de → ru", async () => {
	test.setTimeout(90_000);
	await withBridge(
		BUILD_DIR,
		async (context, id, bridge) => {
			const { page } = await openGermanWithDict(context);
			await peekCue(page, "Erste Zeile.");
			await saveWord(page, "Zeile");
			await page.mouse.move(5, 5, { steps: 3 });
			await peekGerman(page);
			await expect
				.poll(() => inboxFiles(bridge.dataDir), { timeout: 30_000 })
				.toHaveLength(1);
			await useTone(context);
			const panel = await openEpisodePanel(context, id, "youtube:e2ya-de");
			await collectButton(panel).click();
			await page.bringToFront();
			await expect
				.poll(() => inboxFiles(bridge.dataDir), { timeout: 60_000 })
				.toHaveLength(2);
			const second = inboxFiles(bridge.dataDir)[1] ?? "";
			expect(profilesOf(bridge.dataDir, second)).toEqual([GERMAN_PROFILE]);
			const { manifest } = packEntries(bridge.dataDir, second);
			expect(
				manifest.entries.find((e) => e.kind !== "phrase")?.exampleAudio?.file,
			).toMatch(/^Media\//);
			expect(manifest.entries.find((e) => e.kind === "phrase")?.term).toBe(
				"Was ist das?",
			);
		},
		{
			snapshot: bridgeSnapshot([], "2026-11-04T10:00:00Z"),
			args: AUTOPLAY,
		},
	);
});

test("Я7a: время Practice на немецком клипе уходит в Words парой de → ru", async () => {
	test.setTimeout(90_000);
	await withBridge(
		BUILD_DIR,
		async (context, _id, bridge) => {
			features(bridge.dataDir, ["keys", "time"]);
			const { page } = await openGermanWithDict(context);
			await enterPractice(page);
			await page.keyboard.press("Enter");
			await answer(page, "Erste Zeile");
			await page.getByTestId("practice-stop").click();
			await expect.poll(() => practiceTraces(page)).toBe(0);
			await expect
				.poll(async () => (await studyTime(context))?.days[0])
				.toMatchObject({ learningCode: "de", nativeCode: "ru", day: today() });
			await returnToTab(page);
			await expect.poll(() => timeFiles(bridge.dataDir)).toHaveLength(1);
			const [name = ""] = timeFiles(bridge.dataDir);
			expect(readTime(bridge.dataDir, name).items).toMatchObject([
				{ learningCode: "de", nativeCode: "ru", day: today() },
			]);
		},
		{ snapshot: bridgeSnapshot([], "2026-11-04T10:00:00Z") },
	);
});

// Блок Я, этап Я7b — критерий Я7: известные слова из Words — по профилю языка видео.
const settingsStatus = async (context: BrowserContext, id: string) => {
	const panel = await context.newPage();
	await panel.goto(`chrome-extension://${id}/sidepanel.html`);
	await panel.getByRole("tab", { name: "Settings" }).click();
	return panel.getByTestId("known-status");
};

test("Я7: изучаемые en и de — немецкие известные горят на немецкой дорожке, английские — на английской", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id) => {
			// «erste» в английском профиле и «every» в немецком: чужой профиль не горит.
			const { page } = await openGermanWithDict(context, {
				[LEARNING]: ["de", "en"],
			});
			await expect
				.poll(async () =>
					(await readKnown(context))
						.map((row) => `${row.learning}:${row.lemma}`)
						.sort(),
				)
				.toEqual(["de:every", "de:zeile", "en:erste", "en:run"]);
			await peekCue(page, "Erste Zeile.");
			await expect(savedWords(page)).toHaveText(["Zeile"], DICT_LOAD);

			const english = await openFakeYoutube(context, true, SAVED_VIDEO);
			await peekIdiomCue(english.page, 1);
			await expect(savedWords(english.page)).toHaveText(["run"], DICT_LOAD);
			await expect(await settingsStatus(context, id)).toContainText(
				"Connected",
			);
		},
		{
			snapshot: bridgeSnapshotDe(
				["run", "erste"],
				["die Zeile", "every", "der"],
				"2026-11-04T10:00:00Z",
			),
		},
	);
});

test("Я7: профиля de в Words нет — без ошибки и без немецкой подсветки; английский горит", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id) => {
			const { page } = await openGermanWithDict(context, {
				[LEARNING]: ["de", "en"],
			});
			await expect(await settingsStatus(context, id)).toContainText(
				"Connected",
				{ timeout: 30_000 },
			);
			await expect
				.poll(async () => (await readKnown(context)).map((row) => row.lemma))
				.toEqual(["run"]);
			await page.bringToFront();
			await peekCue(page, "Erste Zeile.");
			await expect(word(page, "Zeile")).toBeVisible();
			await expect(savedWords(page)).toHaveCount(0);
		},
		{ snapshot: bridgeSnapshot(["run"], "2026-11-04T10:00:00Z") },
	);
});

test("Я7: немецкое слово ушло в Words и там удалено — уходит из коллекции", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, _id, bridge) => {
			const { page } = await openGermanWithDict(context, {
				[LEARNING]: ["de", "en"],
			});
			await peekCue(page, "Erste Zeile.");
			await saveWord(page, "Zeile");
			await expect
				.poll(async () => (await readWords(context))[0]?.exportedAt, {
					timeout: 30_000,
				})
				.toBeGreaterThan(0);
			// Слово в Words есть — остаётся.
			writeFileSync(
				join(bridge.dataDir, "snapshot.json"),
				JSON.stringify(
					bridgeSnapshotDe(["run"], ["Zeile"], "2030-01-01T00:00:00Z"),
				),
			);
			await returnToTab(page);
			await expect
				.poll(() => bridge.log().filter((l) => l.op === "snapshot").length)
				.toBeGreaterThan(1);
			expect(await readWords(context)).toHaveLength(1);
			// Удалили в Words — уходит.
			writeFileSync(
				join(bridge.dataDir, "snapshot.json"),
				JSON.stringify(
					bridgeSnapshotDe(["run"], ["Haus"], "2030-01-02T00:00:00Z"),
				),
			);
			await returnToTab(page);
			await expect.poll(async () => (await readWords(context)).length).toBe(0);
			// Отмену в Words не ставим: там слова уже нет.
			expect(
				inboxFiles(bridge.dataDir).filter((n) => n.endsWith(".wordsremove")),
			).toEqual([]);
		},
		{
			snapshot: bridgeSnapshotDe(["run"], ["Haus"], "2026-11-04T10:00:00Z"),
		},
	);
});

// Блок Я, этап Я8a — Practice и подсветка по языку дорожки.
/** Ролик блока Я с одним изучаемым языком; EX выключен — Practice от него не зависит. */
async function openLangPractice(context: BrowserContext, lang: "de" | "es") {
	await storeSettings(context, { [LEARNING]: [lang] });
	return openFakeYoutube(context, false, {
		id: `e2ya-${lang}`,
		ready: `5 фраз для e2ya-${lang} (youtube:e2ya-${lang}:${lang}.human)`,
	});
}

test("Я8a: немецкий клип — круг до итогов; ß без раскладки — «почти», ошибка — в дневник с немецкой дорожкой", async () => {
	test.setTimeout(90_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openLangPractice(context, "de");
		await enterPractice(page);
		await page.keyboard.press("Enter");
		await answer(page, "Erste Zeile");
		await answer(page, "Zweite Zelle");
		await answer(page, "was ist das");
		await answer(page, "Vierte Zeile");
		await waitBox(page);
		await typed(page, "Funfte Zeile");
		await page.keyboard.press("Enter");
		await expect(gameMarked(page)).toBeVisible();
		await expect(
			gameMarked(page).locator('.word[data-mark="almost"]'),
		).toHaveCount(1);
		await page.keyboard.press("Enter");
		await expect(gameTotal(page, "phrases")).toHaveText("5");
		await expect(gameTotal(page, "right")).toHaveText("4");
		await expect
			.poll(async () =>
				(await readPeeks(context)).map((row) => [row.text, row.trackKey]),
			)
			.toEqual([["Zweite Zeile.", "youtube:e2ya-de:de.human"]]);
	});
});

test("Я8a: испанский клип — «da la» спрашивается, круг до итогов", async () => {
	test.setTimeout(90_000);
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openLangPractice(context, "es");
		await enterPractice(page);
		await page.keyboard.press("Enter");
		await answer(page, "Primera línea");
		await answer(page, "Segunda linea");
		await answer(page, "Qué es esto");
		await waitBox(page);
		// До Я8a «da» и «la» были напевкой: клеток было две.
		await expect(gameBoxes(page)).toHaveCount(4);
		await typed(page, "Le da la mano");
		await page.keyboard.press("Enter");
		await expect(gameMarked(page)).toBeVisible();
		await page.keyboard.press("Enter");
		await answer(page, "Quinta línea");
		await expect(gameTotal(page, "phrases")).toHaveText("5");
		await expect(gameTotal(page, "right")).toHaveText("5");
		await expect.poll(() => readPeeks(context)).toEqual([]);
	});
});

/** Слово коллекции прямо в базу: немецкое и английское с одной леммой иначе не получить. */
async function putWord(
	context: BrowserContext,
	row: { id: string; learning: string; lemma: string; videoKey: string },
) {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	await worker.evaluate(
		(word) =>
			new Promise<void>((done, fail) => {
				const open = indexedDB.open("words-ex");
				open.onerror = () => fail(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const tx = db.transaction("words", "readwrite");
					tx.objectStore("words").put({
						id: word.id,
						videoKey: word.videoKey,
						cueId: "0",
						startMs: 0,
						endMs: 1000,
						term: word.lemma,
						lemmas: [word.lemma],
						meaning: "",
						generalMeanings: [],
						example: word.lemma,
						createdAt: Date.now(),
						learning: word.learning,
					});
					tx.oncomplete = () => {
						db.close();
						done();
					};
					tx.onerror = () => fail(tx.error);
				};
			}),
		row,
	);
}

test("Я8a: сохранённые горят только на дорожке своего языка", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		// База уже есть: английский ролик её создал.
		const english = await openFakeYoutube(context, true, SAVED_VIDEO);
		const other = "youtube:other";
		await putWord(context, {
			id: "de-run",
			learning: "de",
			lemma: "run",
			videoKey: other,
		});
		await putWord(context, {
			id: "en-every",
			learning: "en",
			lemma: "every",
			videoKey: other,
		});
		await putWord(context, {
			id: "de-zeile",
			learning: "de",
			lemma: "zeile",
			videoKey: other,
		});
		await putWord(context, {
			id: "en-erste",
			learning: "en",
			lemma: "erste",
			videoKey: other,
		});
		await english.page.close();

		// «They run every day.»: немецкое «run» не горит, английское «every» — да.
		const again = await openFakeYoutube(context, true, SAVED_VIDEO);
		await peekIdiomCue(again.page, 1);
		await expect(savedWords(again.page)).toHaveText(["every"], DICT_LOAD);

		// «Erste Zeile.»: английское «erste» не горит, немецкое «Zeile» — да.
		const { page } = await openGermanWithDict(context, {
			[LEARNING]: ["de", "en"],
		});
		await peekCue(page, "Erste Zeile.");
		await expect(savedWords(page)).toHaveText(["Zeile"], DICT_LOAD);
	});
});

// Блок Я, этап Я8b — экспорт субтитров на языке видео.
test("Я8b: немецкий ролик — файлы называются по паре de → ru, внутри немецкий текст и немецкие слова", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openGermanWithDict(context, {
			[LEARNING]: ["de", "en"],
		});
		await peekCue(page, "Erste Zeile.");
		await word(page, "Zeile").hover();
		await add(page).click();
		await expect.poll(async () => (await readWords(context)).length).toBe(1);

		const panel = await openEpisodePanel(context, id, "youtube:e2ya-de");
		await expect(panel.getByTestId("episode-translation")).toHaveText(
			"Chrome: 5 of 5 — done",
		);
		await spyDownloads(panel);
		const file = panel.getByTestId("subtitles-file");
		const download = async (n: number) => {
			await panel.getByTestId("subtitles-button").click();
			await expect
				.poll(async () => (await readDownloads(panel)).length, {
					timeout: 15_000,
				})
				.toBe(n);
			return (await readDownloads(panel))[n - 1];
		};

		await expect(file).toHaveText(/\.de-ru\.srt$/);
		const both = await download(1);
		expect(both?.name).toMatch(/\.de-ru\.srt$/);
		expect(both?.text).toContain("Erste Zeile.\nru: Erste Zeile.");

		await panel.getByTestId("subtitles-lang-orig").check();
		await expect(file).toHaveText(/\.de\.srt$/);
		const original = await download(2);
		expect(original?.text).toContain(
			"1\n00:00:01,000 --> 00:00:03,000\nErste Zeile.",
		);

		await panel.getByTestId("subtitles-format-txt").check();
		await expect(panel.getByTestId("subtitles-lang-tr")).toBeVisible();
		await expect(
			panel.locator("label", { has: panel.getByTestId("subtitles-lang-tr") }),
		).toHaveText("Russian");
		await panel.getByTestId("subtitles-lang-tr").check();
		await expect(file).toHaveText(/\.ru\.txt$/);

		await panel.getByTestId("subtitles-format-md").check();
		const md = await download(3);
		expect(md?.text).toContain("Erste Zeile.");

		// Зелёные слова — по словарю de: «Zeile» в двух репликах, первая — 1 с.
		await panel.getByTestId("subtitles-format-words").check();
		await panel.getByTestId("subtitles-list-all").check();
		const all = await download(4);
		expect(all?.name).toMatch(/\.words\.txt$/);
		expect(all?.text).toMatch(/^Zeile — /);
	});
});

test("Я8b: Meanings in English — перевод «.de-en», подпись English; старый выбор «ru» — перевод", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await openGermanWithDict(context, { "words-ex:meanings": "en" });
		const panel = await openEpisodePanel(context, id, "youtube:e2ya-de");
		// Выбор, запомненный до Я8b: «ru» — это перевод.
		await panel.evaluate(() =>
			localStorage.setItem(
				"words-ex:subtitles-export",
				JSON.stringify({ format: "txt", lang: "ru", list: "all" }),
			),
		);
		await panel.reload();
		await expect(panel.getByTestId("subtitles-lang-tr")).toBeChecked();
		await expect(
			panel.locator("label", { has: panel.getByTestId("subtitles-lang-tr") }),
		).toHaveText("English");
		await expect(panel.getByTestId("subtitles-file")).toHaveText(/\.en\.txt$/);
		await panel.getByTestId("subtitles-lang-both").check();
		await expect(panel.getByTestId("subtitles-file")).toHaveText(
			/\.de-en\.txt$/,
		);
	});
});

// Блок Я, этап Я9a: письмо без пробелов — деление на слова; попап открывается на слове (с Я9b — по
// словарю, это ниже). Двойники `e2ya-ja`, `e2ya-zh`, `e2ya-jaasr` — в youtube-page.html, субтитры свои.
const wordTexts = (page: Page) =>
	page.locator("#words-ex-overlay .w").allTextContents();

async function peekSecond(page: Page, text: string) {
	await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
	await setTime(page, 5500);
	await page.keyboard.press("ArrowLeft");
	await expect(cueText(page)).toHaveText(text);
}

test("Я9a: японский ролик — реплика делится на слова, попап открывается на слове", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await storeSettings(context, { [LEARNING]: ["ja"] });
		const { page } = await openFakeYoutube(context, true, {
			id: "e2ya-ja",
			ready: "5 фраз для e2ya-ja (youtube:e2ya-ja:ja.human)",
		});
		await peekSecond(page, "日本語を勉強しています。");
		expect(await wordTexts(page)).toEqual([
			"日本語",
			"を",
			"勉強",
			"しています",
		]);
		await word(page, "勉強").hover();
		await expect(popup(page)).toBeVisible();
	});
});

test("Я9a: китайский ролик (zh-Hans) — слова по отдельности, попап открывается на слове", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await storeSettings(context, { [LEARNING]: ["zh"] });
		const { page } = await openFakeYoutube(context, true, {
			id: "e2ya-zh",
			ready: "5 фраз для e2ya-zh (youtube:e2ya-zh:zh-hans.human)",
		});
		await peekSecond(page, "我今天去学校学习中文。");
		expect(await wordTexts(page)).toEqual([
			"我",
			"今天",
			"去",
			"学校",
			"学习",
			"中文",
		]);
		await word(page, "学习").hover();
		await expect(popup(page)).toBeVisible();
	});
});

test("Я9a: японский ASR — куски склеены в слова, фраза без пробелов, подсветка по словам", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await storeSettings(context, { [LEARNING]: ["ja"] });
		const { page } = await openFakeYoutube(context, true, {
			id: "e2ya-jaasr",
			ready: "3 фраз для e2ya-jaasr (youtube:e2ya-jaasr:ja.asr)",
		});
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
		await setTime(page, 9800);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("コーヒー​を​飲みました");
		expect(await wordTexts(page)).toEqual(["コーヒー", "を", "飲みました"]);
		await expect.poll(async () => (await state(page)).paused).toBe(true);

		// ↓ — повтор: слова загораются по порядку, к концу не приглушено ни одно.
		await recordAhead(page);
		await page.keyboard.press("ArrowDown");
		await expect.poll(async () => (await state(page)).paused).toBe(false);
		await expect.poll(async () => (await state(page)).paused).toBe(true);
		const { ahead: log } = await recorded(page);
		expect(log[0]).toBeGreaterThanOrEqual(2);
		expect(log).toEqual([...log].sort((a, b) => b - a));
		expect(log.at(-1)).toBe(0);

		await word(page, "飲みました").hover();
		await expect(popup(page)).toBeVisible();
	});
});

// Блок Я, этап Я9b — критерий: японский и китайский ролики без ключа и без сети — попап по словарю
// языка: начальная форма с чтением и значение; «+» уносит слово с чтением.
async function openWithDict(
	context: BrowserContext,
	lang: "ja" | "zh",
	video: { id: string; ready: string },
) {
	const logs = await workerLogs(context);
	await storeSettings(context, { [LEARNING]: [lang] });
	const opened = await openFakeYoutube(context, true, video);
	await waitDict(logs, lang);
	return opened;
}

/** Сеть выключена: дальше — только IndexedDB расширения. Вернёт адреса, ушедшие наружу. */
async function goOffline(context: BrowserContext) {
	const online: string[] = [];
	context.on("request", (req) => {
		if (!req.url().startsWith("chrome-extension://")) online.push(req.url());
	});
	await context.setOffline(true);
	return online;
}

test("Я9b: японский ролик без ключа и без сети — попап «飲む · のむ» и значение; «+» уносит слово с чтением", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openWithDict(context, "ja", {
			id: "e2ya-ja",
			ready: "5 фраз для e2ya-ja (youtube:e2ya-ja:ja.human)",
		});
		const online = await goOffline(context);

		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
		await setTime(page, 8500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("コーヒーを飲みました。");
		await word(page, "飲みました").hover();
		await expect(lemmaLine(page)).toHaveText("飲む · のむ");
		await expect(popup(page)).toContainText("пить");
		// Строки Chrome (подделка пишет `ru: …`) нет: перевод — словарный.
		await expect(popup(page)).not.toContainText("ru: 飲みました");
		await expect(popup(page).getByTestId("dict-progress")).toHaveCount(0);

		// «+» без ключа: начальная форма иероглифами, чтение — в транскрипции.
		await add(page).click();
		await expect(added(page)).toBeVisible();
		await expect.poll(async () => (await readWords(context)).length).toBe(1);
		const [saved] = await readWords(context);
		expect(saved).toMatchObject({
			term: "飲む",
			lemmas: ["飲む"],
			ipa: "のむ",
			learning: "ja",
		});

		// Частица — свой перевод, без строки леммы.
		await page.mouse.move(5, 5, { steps: 3 });
		await word(page, "を").hover();
		await expect(popup(page)).toContainText("прямое дополнение");
		await expect(lemmaLine(page)).toHaveCount(0);

		expect(online).toEqual([]);
		await context.setOffline(false);
	});
});

test("Я10a Н7: японское слово без русских значений, переводчика нет — английское значение статьи", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await fakeTranslator(context, "unavailable");
		const { page } = await openWithDict(context, "ja", {
			id: "e2ya-ja",
			ready: "5 фраз для e2ya-ja (youtube:e2ya-ja:ja.human)",
		});
		const online = await goOffline(context);

		await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
		await setTime(page, 11500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("四番目の行です。");
		// У «番目» в словаре только английская подпись: раньше — «not in the dictionary».
		await word(page, "番目").hover();
		await expect(popup(page)).toContainText("ordinal numeral");
		await expect(popup(page)).not.toContainText("not in the dictionary");

		expect(online).toEqual([]);
		await context.setOffline(false);
	});
});

test("Я9b: китайский ролик (zh-Hans) без ключа и без сети — «学习 · xuéxí» и значение, «+» — запись как в реплике", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openWithDict(context, "zh", {
			id: "e2ya-zh",
			ready: "5 фраз для e2ya-zh (youtube:e2ya-zh:zh-hans.human)",
		});
		const online = await goOffline(context);

		await peekSecond(page, "我今天去学校学习中文。");
		await word(page, "学习").hover();
		await expect(lemmaLine(page)).toHaveText("学习 · xuéxí");
		await expect(popup(page)).toContainText("учиться");
		await expect(popup(page)).not.toContainText("ru: 学习");

		await add(page).click();
		await expect(added(page)).toBeVisible();
		await expect.poll(async () => (await readWords(context)).length).toBe(1);
		const [saved] = await readWords(context);
		expect(saved).toMatchObject({
			term: "学习",
			lemmas: ["學習"],
			ipa: "xuéxí",
			learning: "zh",
		});

		expect(online).toEqual([]);
		await context.setOffline(false);
	});
});

// Блок Я, этап Я9c: Practice на японском и китайском. Набор через IME — по CDP: Chromium сам шлёт
// `compositionstart`, `input` с `isComposing` и `compositionend`, как при настоящей раскладке.
async function compose(page: Page, text: string, keys: string[] = []) {
	const cdp = await page.context().newCDPSession(page);
	const letters = Array.from(text);
	for (let k = 1; k <= letters.length; k++) {
		const part = letters.slice(0, k).join("");
		await cdp.send("Input.imeSetComposition", {
			text: part,
			selectionStart: part.length,
			selectionEnd: part.length,
		});
	}
	// Клавиши посреди набора: у IME они выбирают вариант, Chrome шлёт их с `isComposing`. Через
	// `keyboard.press` нельзя: синтетический Enter вставил бы перевод строки мимо IME.
	for (const key of keys)
		await page.evaluate((name) => {
			let el: Element | null = document.activeElement;
			while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
			el?.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: name,
					isComposing: true,
					bubbles: true,
					composed: true,
					cancelable: true,
				}),
			);
		}, key);
	await cdp.send("Input.insertText", { text });
	await cdp.detach();
}

async function composeAnswer(page: Page, text: string) {
	await waitBox(page);
	await compose(page, text);
	await page.keyboard.press("Enter");
	await expect(gameMarked(page)).toBeVisible();
}

test("Я9c: японский клип — фраза одним набором IME раскладывается по клеткам; Enter посреди набора не проверяет; дакутэн — «почти»", async () => {
	test.setTimeout(90_000);
	await withExtension(BUILD_DIR, async (context) => {
		await storeSettings(context, { [LEARNING]: ["ja"] });
		const { page } = await openFakeYoutube(context, false, {
			id: "e2ya-ja",
			ready: "5 фраз для e2ya-ja (youtube:e2ya-ja:ja.human)",
		});
		await enterPractice(page);
		await page.keyboard.press("Enter");
		await composeAnswer(page, "最初の行です");
		await page.keyboard.press("Enter");
		// Вторая фраза: Enter и пробел во время набора — у IME.
		await waitBox(page);
		await expect(gameBoxes(page)).toHaveCount(4);
		await compose(page, "日本語を勉強しています", ["Enter", " "]);
		await expect(gameMarked(page)).toHaveCount(0);
		expect(await boxValues(page)).toEqual([
			"日本語",
			"を",
			"勉強",
			"しています",
		]);
		await page.keyboard.press("Enter");
		await expect(gameMarked(page)).toBeVisible();
		await expect(
			gameMarked(page).locator('.word[data-mark="right"]'),
		).toHaveCount(4);
		await page.keyboard.press("Enter");
		// ピ вместо ヒ — «почти».
		await composeAnswer(page, "コーピーを飲みました");
		await expect(
			gameMarked(page).locator('.word[data-mark="almost"]'),
		).toHaveCount(1);
		await page.keyboard.press("Enter");
		// Кусками: второй кусок дописывается к последнему слову первого.
		await waitBox(page);
		await compose(page, "四番目の");
		await compose(page, "行です");
		await page.keyboard.press("Enter");
		await expect(gameMarked(page)).toBeVisible();
		await expect(
			gameMarked(page).locator('.word:not([data-mark="right"])'),
		).toHaveCount(0);
		await page.keyboard.press("Enter");
		// Кана вместо иероглифов — ошибка.
		await composeAnswer(page, "ごばんめの行です");
		await expect(
			gameMarked(page).locator('.word[data-mark="wrong"]'),
		).not.toHaveCount(0);
		await page.keyboard.press("Enter");
		await expect(gameTotal(page, "phrases")).toHaveText("5");
		await expect(gameTotal(page, "right")).toHaveText("4");
	});
});

test("Я9c: китайский клип — фраза одним набором раскладывается по клеткам, круг до итогов", async () => {
	test.setTimeout(90_000);
	await withExtension(BUILD_DIR, async (context) => {
		await storeSettings(context, { [LEARNING]: ["zh"] });
		const { page } = await openFakeYoutube(context, false, {
			id: "e2ya-zh",
			ready: "5 фраз для e2ya-zh (youtube:e2ya-zh:zh-hans.human)",
		});
		await enterPractice(page);
		await page.keyboard.press("Enter");
		for (const text of [
			"第一行",
			"我今天去学校学习中文",
			"这是什么",
			"第四行",
			"第五行",
		]) {
			await composeAnswer(page, text);
			await expect(
				gameMarked(page).locator('.word:not([data-mark="right"])'),
			).toHaveCount(0);
			await page.keyboard.press("Enter");
		}
		await expect(gameTotal(page, "phrases")).toHaveText("5");
		await expect(gameTotal(page, "right")).toHaveText("5");
	});
});

// Этап 30a: псевдоязык `qps` (только сборка E2E и dev) — каждая строка каталога в ⟦⟧ и без
// латиницы. Латиница на экране — строка мимо каталога. Содержимое (субтитры, слова, словарь) — в `skip`.
// Не интерфейс: субтитры и их слова, перевод, название видео, сайты из списка исключений;
// языки в списке «Interface» — своими именами («English»).
const CONTENT = [
	"#words-ex-overlay .lines",
	"[data-testid=translation]",
	"[data-testid=episode-title]",
	".w",
	"h1",
	"[data-testid=practice-translation]",
	"[data-testid=practice-strip] i",
	"[data-testid^=language-ui-]",
	"[data-testid=excluded-item] span",
	"[data-testid=episode-picker] option",
	"[data-testid=peek-text]",
	"[data-testid=subtitles-file]",
];

test("Э30a: псевдоязык — в панели, оверлее, попапе, меню и Practice ни одной строки мимо каталога", async () => {
	test.setTimeout(150_000);
	await withExtension(BUILD_DIR, async (context, id) => {
		await storeSettings(context, { "words-ex:ui-lang": "qps" });
		const leaks: string[] = [];
		const scan = async (
			page: Page,
			roots: string[],
			skip: string[] = [],
			allowed: string[] = [],
		) => leaks.push(...(await pseudoLeaks(page, roots, skip, allowed)));

		// Панель: «Серия» без видео, «Настройки», лист «Language» со списками.
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await expect(panel.getByRole("tab").first()).toHaveText(/^⟦/);
		await scan(panel, ["main"], CONTENT);
		await panel.getByRole("tab").nth(1).click();
		await expect(panel.getByTestId("language-row")).toBeVisible();
		await scan(
			panel,
			["main"],
			[".web-probe", ".bridge-probe", ...CONTENT],
			["Lucide", "flag-icons"],
		);
		await panel.getByTestId("language-row").click();
		await scan(panel, ["[data-testid=language-sheet]"], CONTENT);
		for (const list of [
			"language-learning",
			"language-ui",
			"language-meanings",
		]) {
			await panel.getByTestId(list).click();
			await scan(panel, ["[data-testid=language-sheet]"], CONTENT);
			await panel.getByTestId(list).click();
		}
		await panel.getByTestId("language-done").click();

		// YouTube: кнопка в плеере, оверлей «на слух», попап слова, меню редактора субтитров.
		const { page } = await openFakeYoutube(context, true, WORDS_VIDEO);
		await peekFirst(page);
		await scan(page, ["#words-ex-button", "#words-ex-overlay"], CONTENT);
		await word(page, "ran").hover();
		await expect(popup(page)).toBeVisible(DICT_LOAD);
		await scan(
			page,
			["[data-testid=word-popup]"],
			[".ru-word", ".head", ".lemma", ".forms", ".def"],
		);
		await word(page, "ran").click({ button: "right" });
		await expect(page.getByTestId("style-menu")).toBeVisible();
		await scan(page, ["[data-testid=style-menu]"], CONTENT);
		await page.keyboard.press("Escape");

		// Панель с открытой серией.
		const episode = await openEpisodePanel(context, id, "youtube:e2w");
		await expect(episode.getByTestId("episode-subtitles")).toHaveText(/⟧/);
		await scan(episode, ["main"], CONTENT);

		// Practice: старт, игра, проверка, итоги.
		const game = (await openPractice(context)).page;
		await practiceButton(game).click();
		// Фразы готовы: «⟦4 lines⟧», а не «загрузка».
		await expect(practiceStatus(game)).toHaveText(/^⟦4 /);
		await expect.poll(async () => (await state(game)).paused).toBe(true);
		await scan(game, ["#words-ex-practice-panel"], CONTENT);
		await game.keyboard.press("Enter");
		await waitBox(game);
		await scan(game, ["#words-ex-practice-panel"], CONTENT);
		await typed(game, "red dogs sleep here");
		await game.keyboard.press("Enter");
		await expect(gameMarked(game)).toBeVisible();
		await scan(game, ["#words-ex-practice-panel"], CONTENT);
		await game.keyboard.press("Enter");
		await answer(game, "blue dogs run");
		await answer(game, "red cats sleep here");
		await answer(game, "green birds dont sing");
		await expect(game.getByTestId("practice-skip")).toBeVisible();
		await game.keyboard.press("Enter");
		await answer(game, "slow fish swim");
		await expect(gameTotal(game, "phrases")).toHaveText("5");
		await scan(game, ["#words-ex-practice-panel"], CONTENT);

		expect(leaks).toEqual([]);
	});
});

// Этап 30b: флаги у языков во всех четырёх списках; закрытая кнопка — с флагом выбранного.
const flagsOf = (scope: ReturnType<Page["getByTestId"]>) =>
	scope.locator("img.flag").evaluateAll(async (imgs) => {
		await Promise.all(
			imgs.map((img) => (img as HTMLImageElement).decode().catch(() => {})),
		);
		return imgs.map((img) => ({
			flag: img.getAttribute("data-flag"),
			loaded: (img as HTMLImageElement).naturalWidth > 0,
		}));
	});

test("Э30b: флаги — в «Язык видео», «Learning», «Interface» и «Meanings in»", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await storeSettings(context, { [LEARNING]: ["de", "en"] });
		await openFakeYoutube(context, true, {
			id: "e2ya-mix",
			ready: deReady("e2ya-mix"),
		});
		const panel = await openEpisodePanel(context, id, "youtube:e2ya-mix");
		await expect(videoLang(panel)).toHaveText("Auto (German)");
		await expect
			.poll(() => flagsOf(videoLang(panel)))
			.toEqual([{ flag: "de", loaded: true }]);
		await videoLang(panel).click();
		await expect(
			panel.getByTestId("video-lang-auto").locator("img"),
		).toHaveCount(0);
		expect(await flagsOf(panel.getByTestId("video-lang-de"))).toEqual([
			{ flag: "de", loaded: true },
		]);
		expect(await flagsOf(panel.getByTestId("video-lang-en"))).toEqual([
			{ flag: "gb", loaded: true },
		]);
		await videoLang(panel).click();

		await panel.getByRole("tab", { name: "Settings" }).click();
		await panel.getByTestId("language-row").click();
		const sheet = panel.getByTestId("language-sheet");
		// Закрытые кнопки: изучаемые по названию (English, German), интерфейс, значения.
		expect(await flagsOf(panel.getByTestId("language-learning"))).toEqual([
			{ flag: "gb", loaded: true },
			{ flag: "de", loaded: true },
		]);
		expect(await flagsOf(panel.getByTestId("language-ui"))).toEqual([
			{ flag: "gb", loaded: true },
		]);
		expect(await flagsOf(panel.getByTestId("language-meanings"))).toEqual([
			{ flag: "ru", loaded: true },
		]);
		for (const [list, count] of [
			["language-learning", 31],
			["language-ui", UI_LANGS.length],
			["language-meanings", 31],
		] as const) {
			await panel.getByTestId(list).click();
			const options = sheet.getByRole("option");
			await expect(options).toHaveCount(count);
			const flags = await options.evaluateAll(async (items) => {
				await Promise.all(
					items.map((item) =>
						(item.querySelector("img.flag") as HTMLImageElement | null)
							?.decode()
							.catch(() => {}),
					),
				);
				return items.map((item) => {
					const img = item.querySelector("img.flag") as HTMLImageElement | null;
					return !!img && img.naturalWidth > 0;
				});
			});
			expect(flags, list).toEqual(Array(count).fill(true));
			await panel.getByTestId(list).click();
		}
	});
});

// Этап 30b: псевдоязык — длинные строки (qps) и справа налево (qps-plocm). Скриншоты — в
// `.output/e2e-shots/30/` для ручного взгляда.
const SHOTS = resolve(".output/e2e-shots/30");

test("Э30b: псевдоязык — длинные строки и справа налево ничего не ломают", async () => {
	test.setTimeout(150_000);
	await withExtension(BUILD_DIR, async (context, id) => {
		await storeSettings(context, { [LEARNING]: ["de", "en"] });
		const problems: string[] = [];
		const check = async (page: Page, roots: string[], where: string) => {
			for (const p of await layoutProblems(page, roots))
				problems.push(`${where}: ${p}`);
		};
		const { page } = await openFakeYoutube(context, true, WORDS_VIDEO);
		for (const lang of ["qps", "qps-plocm"] as const) {
			const dir = lang === "qps" ? "ltr" : "rtl";
			await storeSettings(context, { "words-ex:ui-lang": lang });
			const panel = await openEpisodePanel(context, id, "youtube:e2w");
			await panel.setViewportSize({ width: 360, height: 900 });
			await expect(panel.locator("html")).toHaveAttribute("dir", dir);
			await expect(panel.getByTestId("episode-subtitles")).toHaveText(/⟧/);
			await check(panel, ["main"], `${lang} «Серия»`);
			await panel.screenshot({
				path: `${SHOTS}/${lang}-episode.png`,
				fullPage: true,
			});
			await panel.getByRole("tab").nth(1).click();
			await expect(panel.getByTestId("language-row")).toBeVisible();
			await check(panel, ["main"], `${lang} «Настройки»`);
			await panel.screenshot({
				path: `${SHOTS}/${lang}-settings.png`,
				fullPage: true,
			});
			await panel.getByTestId("language-row").click();
			await check(panel, ["[data-testid=language-sheet]"], `${lang} лист`);
			await panel.getByTestId("language-learning").click();
			await check(panel, ["[data-testid=language-sheet]"], `${lang} список`);
			await panel.screenshot({ path: `${SHOTS}/${lang}-language.png` });
			await panel.close();
		}

		// Оверлей при интерфейсе справа налево: подписи — rtl, английская реплика — ltr.
		await page.close();
		const rtl = (await openFakeYoutube(context, true, WORDS_VIDEO)).page;
		await peekFirst(rtl);
		const dirs = await rtl.evaluate(() => {
			const shadow = document.querySelector("#words-ex-overlay")?.shadowRoot;
			const root = shadow
				?.querySelector(".lines")
				?.parentElement?.closest("[dir]");
			const lines = shadow?.querySelector(".lines");
			return {
				ui: root?.getAttribute("dir"),
				cue: lines ? getComputedStyle(lines).direction : null,
			};
		});
		expect(dirs).toEqual({ ui: "rtl", cue: "ltr" });
		await word(rtl, "ran").hover();
		await expect(popup(rtl)).toBeVisible(DICT_LOAD);
		await check(
			rtl,
			["#words-ex-overlay", "#words-ex-controls"],
			"оверлей rtl",
		);
		await rtl.screenshot({ path: `${SHOTS}/qps-plocm-overlay.png` });

		// Practice: панель справа налево, клетки английской фразы — слева направо.
		const game = (await openPractice(context)).page;
		await practiceButton(game).click();
		// Фразы готовы: «⟦4 lines⟧», а не «загрузка».
		await expect(practiceStatus(game)).toHaveText(/^⟦4 /);
		await expect.poll(async () => (await state(game)).paused).toBe(true);
		await game.keyboard.press("Enter");
		await waitBox(game);
		const practice = await game.evaluate(() => {
			const shadow = document.querySelector(
				"#words-ex-practice-panel",
			)?.shadowRoot;
			return {
				ui: shadow?.querySelector(".root")?.getAttribute("dir"),
				words: shadow?.querySelector(".words")?.getAttribute("dir"),
			};
		});
		expect(practice).toEqual({ ui: "rtl", words: "ltr" });
		await check(game, ["#words-ex-practice-panel"], "Practice rtl");
		await game.screenshot({ path: `${SHOTS}/qps-plocm-practice.png` });

		expect(problems).toEqual([]);
	});
});

// Этап 30b: имя, описание и команда манифеста — из `_locales`.
test("Э30b: манифест берёт название и описание из _locales", async () => {
	const manifest = JSON.parse(
		readFileSync(resolve(BUILD_DIR, "manifest.json"), "utf8"),
	) as {
		name: string;
		description: string;
		default_locale: string;
		action: { default_title: string };
		commands: Record<string, { description: string }>;
	};
	expect(manifest.name).toBe("__MSG_extName__");
	expect(manifest.description).toBe("__MSG_extDescription__");
	expect(manifest.default_locale).toBe("en");
	expect(manifest.action.default_title).toBe("Words EX");
	expect(manifest.commands["collect-audio"]?.description).toBe(
		"__MSG_collectAudio__",
	);
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		const messages = await panel.evaluate(() => {
			const { chrome } = globalThis as unknown as {
				chrome: { i18n: { getMessage(name: string): string } };
			};
			return ["extName", "extDescription", "collectAudio"].map((n) =>
				chrome.i18n.getMessage(n),
			);
		});
		expect(messages).toEqual([
			"Words EX: Language Learning with Subtitles",
			"Learn a language from YouTube and Netflix by ear: subtitles stay hidden until you need them. 31 languages, free, no account.",
			"Collect phrase audio for Words",
		]);
	});
});

// Этап 30c: интерфейс на настоящем языке — ни одной английской строки каталога (у которой есть
// перевод), вёрстка не ломается. de — самый частый, fi — самые длинные слова, ja — без
// пробелов, ar — справа налево. Скриншоты — в
// `.output/e2e-shots/30/`.
for (const lang of ["de", "fi", "ja", "ar"] as const)
	test(`Э30c: интерфейс на ${lang} — ни одной английской строки, вёрстка цела`, async () => {
		test.setTimeout(150_000);
		const english = untranslatedEnglish(lang);
		await withExtension(BUILD_DIR, async (context, id) => {
			await storeSettings(context, { "words-ex:ui-lang": lang });
			const leaks: string[] = [];
			const problems: string[] = [];
			const check = async (page: Page, roots: string[], where: string) => {
				for (const p of await englishLeaks(page, roots, english, CONTENT))
					leaks.push(`${where}: ${p}`);
				for (const p of await layoutProblems(page, roots))
					problems.push(`${where}: ${p}`);
			};
			const shot = (page: Page, name: string, fullPage = false) =>
				page.screenshot({ path: `${SHOTS}/${lang}-${name}.png`, fullPage });

			// YouTube: кнопка, оверлей «на слух», попап слова, меню редактора субтитров.
			const { page } = await openFakeYoutube(context, true, WORDS_VIDEO);
			await peekFirst(page);
			await word(page, "ran").hover();
			await expect(popup(page)).toBeVisible(DICT_LOAD);
			await check(
				page,
				["#words-ex-button", "#words-ex-overlay", "#words-ex-controls"],
				"оверлей",
			);
			await shot(page, "overlay");
			await word(page, "ran").click({ button: "right" });
			await expect(page.getByTestId("style-menu")).toBeVisible();
			await check(page, ["[data-testid=style-menu]"], "меню");
			await shot(page, "menu");
			await page.keyboard.press("Escape");

			// Панель: «Серия», «Настройки», лист «Language» и его списки.
			const panel = await openEpisodePanel(context, id, "youtube:e2w");
			await panel.setViewportSize({ width: 360, height: 900 });
			await expect(panel.locator("html")).toHaveAttribute("lang", lang);
			await check(panel, ["main"], "«Серия»");
			await shot(panel, "episode", true);
			await panel.getByRole("tab").nth(1).click();
			await expect(panel.getByTestId("language-row")).toBeVisible();
			await check(panel, ["main"], "«Настройки»");
			await shot(panel, "settings", true);
			await panel.getByTestId("language-row").click();
			for (const list of [
				"language-learning",
				"language-ui",
				"language-meanings",
			]) {
				await panel.getByTestId(list).click();
				await check(panel, ["[data-testid=language-sheet]"], list);
				await panel.getByTestId(list).click();
			}
			await shot(panel, "language");

			// Practice: старт, игра, проверка, итоги.
			const game = (await openPractice(context)).page;
			await practiceButton(game).click();
			await expect(practiceStatus(game)).toHaveText(/^4 /);
			await expect.poll(async () => (await state(game)).paused).toBe(true);
			await check(game, ["#words-ex-practice-panel"], "Practice: старт");
			await game.keyboard.press("Enter");
			await waitBox(game);
			await check(game, ["#words-ex-practice-panel"], "Practice: игра");
			await typed(game, "red dogs sleep here");
			await game.keyboard.press("Enter");
			await expect(gameMarked(game)).toBeVisible();
			await check(game, ["#words-ex-practice-panel"], "Practice: проверка");
			await shot(game, "practice");
			await game.keyboard.press("Enter");
			await answer(game, "blue dogs run");
			await answer(game, "red cats sleep here");
			await answer(game, "green birds dont sing");
			await expect(game.getByTestId("practice-skip")).toBeVisible();
			await game.keyboard.press("Enter");
			await answer(game, "slow fish swim");
			await expect(gameTotal(game, "phrases")).toHaveText("5");
			await check(game, ["#words-ex-practice-panel"], "Practice: итоги");
			await shot(game, "summary");

			expect(leaks).toEqual([]);
			expect(problems).toEqual([]);
		});
	});

// Дизайн по ревью Words (DECISIONS п. 300): фокус с клавиатуры виден на сегментах и в списке
// провайдеров; цвет состояния — у значка, текст ошибки — обычным цветом; цели нажатия ≥ 24 px.
test("Д300: фокус виден, ошибки читаются, «Удалить» ключа — не меньше 24 px", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await storeSettings(context, { "words-ex:ui-lang": "en" });
		const panel = await context.newPage();
		await panel.emulateMedia({ colorScheme: "light" });
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await panel.getByRole("tab").nth(1).click();
		await expect(panel.getByTestId("language-row")).toBeVisible();

		// Tab по панели: где фокус на скрытом input — рамку рисует подпись сегмента или строка.
		const outlines = new Set<string>();
		for (let i = 0; i < 60; i++) {
			await panel.keyboard.press("Tab");
			const kind = await panel.evaluate(() => {
				const el = document.activeElement as HTMLElement | null;
				if (!el?.matches("input[type=radio]")) return null;
				const seg = el.closest(".seg");
				const box = seg
					? (el.nextElementSibling as HTMLElement)
					: el.closest(".pick");
				if (!box) return null;
				const s = getComputedStyle(box);
				return `${seg ? "seg" : "pick"}:${s.outlineStyle}:${s.outlineWidth}`;
			});
			if (kind) outlines.add(kind);
		}
		expect([...outlines].sort()).toEqual(["pick:solid:2px", "seg:solid:2px"]);
		await panel.locator(".pick input").nth(1).focus();
		await panel.screenshot({ path: `${SHOTS}/d300-focus.png` });

		// Текст ошибки — цветом текста, значок ⚠ — тёмно-оранжевым (≥ 3:1 на белом).
		const warning = await panel.evaluate(() => {
			const p = document.createElement("p");
			p.className = "footnote warning-text";
			p.textContent = "x";
			document.querySelector("main")?.append(p);
			const text = getComputedStyle(p).color;
			const mark = getComputedStyle(p, "::before").color;
			const body = getComputedStyle(document.body).color;
			p.remove();
			return { sameAsBody: text === body, mark };
		});
		expect(warning).toEqual({ sameAsBody: true, mark: "rgb(178, 80, 0)" });

		// Кнопка удаления сайта-исключения — цель не меньше 24×24.
		const remove = await panel.evaluate(() => {
			const b = document.createElement("button");
			b.className = "remove";
			b.textContent = "×";
			document.querySelector("main")?.append(b);
			const r = b.getBoundingClientRect();
			b.remove();
			return Math.min(r.width, r.height);
		});
		expect(remove).toBeGreaterThanOrEqual(24);
	});
});
