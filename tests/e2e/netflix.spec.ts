import { resolve } from "node:path";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import {
	AUTOPLAY,
	chooseProvider,
	type FakeCloudOptions,
	fakeClaudeApi,
	fakeGeminiApi,
	fixture,
	importKnownPack,
	isOn,
	openEpisodePanel,
	readAudio,
	readDb,
	readPeeks,
	readWords,
	serveVideo,
	setPower,
	storeSettings,
	translatedLines,
	useTone,
	waitStored,
	withExtension,
	wordsPack,
} from "./helpers";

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
async function openFakeNetflix(
	context: BrowserContext,
	enabled = true,
	{
		watch = "1001",
		phrases = 5,
		query = "",
		ready = `${phrases} фраз для ${watch}`,
	}: { watch?: string; phrases?: number; query?: string; ready?: string } = {},
) {
	await context.route("https://*.oca.nflxvideo.net/**", (route) => {
		const id = new URL(route.request().url()).searchParams.get("t") ?? "";
		const file = id.startsWith("trailer")
			? "e2e-netflix-trailer.ttml"
			: id.startsWith("1002")
				? "e2e-netflix-other.ttml"
				: id.startsWith("1003")
					? "e2e-netflix-sdh.ttml"
					: id.endsWith("-de-cc")
						? "e2e-netflix-de-cc.ttml"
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
	await page.goto(`https://www.netflix.com/watch/${watch}${query}`);
	if (enabled) {
		await setPower(page, true);
		await expect.poll(() => logs.join("\n")).toContain(ready);
	}
	await page.locator("video").evaluate((v: HTMLVideoElement) => v.play());
	// Фокус странице — кликом в пустой угол: клик по плееру ставит паузу.
	await page.mouse.click(5, 715);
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
// Только реплика: перевод живёт в той же плашке ниже (`.ru`).
const cueText = (page: Page) => page.locator("#words-ex-overlay .lines");
const ruText = (page: Page) => page.getByTestId("translation");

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

test("Э33: шрифт «Netflix» — Netflix Sans страницы виден в оверлее", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		await storeSettings(context, {
			"words-ex:subtitle-style": {
				cue: { size: 28, font: "netflix", color: "#ffffff" },
				ru: { size: 22, font: "netflix", color: "#ffe9a8" },
				plate: "dim",
			},
		});
		await userSeek(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 1);
		await expect(cueText(page)).toHaveCSS("font-weight", "700");
		const width = () =>
			page
				.locator("#words-ex-overlay .w")
				.filter({ hasText: /^line$/ })
				.evaluate((el) => el.getBoundingClientRect().width);
		const before = await width();
		// Netflix Sans у нас нет: страница объявляет под этим именем моноширинный шрифт — узкие буквы
		// слова «line» в нём заметно шире.
		await page.addStyleTag({
			content:
				'@font-face { font-family: "Netflix Sans"; src: local("Courier New"); }',
		});
		await expect
			.poll(async () => Math.abs((await width()) - before))
			.toBeGreaterThan(3);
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
		await page.locator('[data-uia="control-fullscreen-enter"]').click();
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
		// Кнопка и меню — внутри полноэкранного элемента.
		await setPower(page, false);
		await expect(native(page)).toBeVisible();
		expect(
			await page.evaluate(() =>
				document.fullscreenElement?.contains(
					document.querySelector("#words-ex-button"),
				),
			),
		).toBe(true);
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
		await expect.poll(() => logs.join("\n")).toContain("2 фраз для 1002");
		await expect(cueText(page)).toHaveCount(0);

		await userSeek(page, 4500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Other episode.");
	});
});

// Этап 3: кнопка в плеере и режим «всегда».
const native = (page: Page) => page.locator(".player-timedtext");

test("Netflix: выключено — дорожка не трогается, родные субтитры, ← уходит сайту", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeNetflix(context, false);
		await page.waitForTimeout(1500);
		expect(await isOn(page)).toBe("false");
		expect(await pageValue<string[]>(page, "__setTrackCalls")).toEqual([]);
		await expect(native(page)).toBeVisible();
		await page.keyboard.press("ArrowLeft");
		expect(await pageValue<string[]>(page, "__siteKeys")).toContain(
			"ArrowLeft",
		);
		await expect(cueText(page)).toHaveCount(0);
		expect(logs.join("\n")).not.toContain("фраз для");
	});
});

test("Netflix: включено — en и С1; выключено — дорожка пользователя вернулась", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		expect(await pageValue<string[]>(page, "__setTrackCalls")).toEqual(["en"]);
		await userSeek(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");

		await setPower(page, false);
		await expect(cueText(page)).toHaveCount(0);
		await expect(native(page)).toBeVisible();
		await expect
			.poll(() => pageValue<string[]>(page, "__setTrackCalls"))
			.toEqual(["en", "cc"]);

		// Снова включили: файл уже пойман, переключать дорожку не нужно.
		await setPower(page, true);
		await expect(native(page)).toBeHidden();
		await userSeek(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		expect(await pageValue<string[]>(page, "__setTrackCalls")).toEqual([
			"en",
			"cc",
		]);
	});
});

test("Netflix: «всегда» — ← в начало фразы без паузы, только через API плеера", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		await setPower(page, true, "always");
		await userSeek(page, 7800);
		await expect(cueText(page)).toHaveText("Third line.");
		// Фраза идёт уже ≥ 0,7 с, а ← всё равно на фразу раньше.
		await page.keyboard.press("ArrowLeft");
		await expect
			.poll(async () => (await pageValue<number[]>(page, "__apiSeeks")).at(-1))
			.toBe(4000);
		await expect.poll(async () => (await state(page)).ms).toBeGreaterThan(6300);
		expect((await state(page)).paused).toBe(false);
		await expect(cueText(page)).toHaveCount(0);
		expect(await pageValue<number>(page, "__directSeeks")).toBe(0);
	});
});

test("Netflix: следующая серия — включено и «всегда» сохранились", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeNetflix(context);
		await setPower(page, true, "always");
		await page.evaluate(() =>
			(window as unknown as { __nextEpisode(): void }).__nextEpisode(),
		);
		await expect.poll(() => logs.join("\n")).toContain("2 фраз для 1002");
		await userSeek(page, 2500);
		await expect(cueText(page)).toHaveText("Other episode.");
		expect(await isOn(page)).toBe("true");
		await expect(native(page)).toBeHidden();
	});
});

test("Netflix: кнопка переживает перерисовку панели, клик по ней не ставит паузу", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		const placed = page.locator(
			'[data-uia="controls-standard"] #words-ex-button',
		);
		await expect(placed).toHaveCount(1);
		await page.evaluate(() =>
			(window as unknown as { __hideControls(): void }).__hideControls(),
		);
		await expect(placed).toHaveCount(0);
		await page.evaluate(() =>
			(window as unknown as { __showControls(): void }).__showControls(),
		);
		await expect(placed).toHaveCount(1);

		await setPower(page, true, "hear");
		expect(await pageValue<number>(page, "__playerClicks")).toBe(0);
		expect((await state(page)).paused).toBe(false);
	});
});

test("Netflix: финальный экран серии — ← выходит из него и работает как обычно", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		await userSeek(page, 5500);
		await page.evaluate(() =>
			(window as unknown as { __postPlay(): void }).__postPlay(),
		);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expect(
			page.locator('[data-uia="watch-credits-seamless-button"]'),
		).toHaveCount(0);
		expect(await pageValue<number>(page, "__postPlayExits")).toBe(1);
		await expectPausedAtEnd(page, 1);
		expect(await pageValue<number>(page, "__directSeeks")).toBe(0);
	});
});

test("Netflix: CC с пометками — пустые реплики пропускаются, пометок и говорящих не видно", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		// Из пяти реплик e2e-netflix-sdh.ttml остаются три: [4–6], [7–9], [13–15] с.
		const { page } = await openFakeNetflix(context, true, {
			watch: "1003",
			phrases: 3,
		});
		await userSeek(page, 4500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("First line.");
		await expectPausedAtEnd(page, 1);

		// → идёт мимо [door creaks] и ♪♪ — на следующую непустую реплику.
		await page.keyboard.press("ArrowRight");
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 2);
		await page.keyboard.press("ArrowRight");
		const lines = cueText(page).locator(".line");
		await expect(lines).toHaveText(["– Hi.", "– Hey."]);
		await expectPausedAtEnd(page, 4);
		await expect(cueText(page).locator(".w")).toHaveText(["Hi", "Hey"]);
		await expect(
			cueText(page)
				.locator(".w")
				.evaluateAll((els) => els.map((el) => el.getAttribute("data-i"))),
		).resolves.toEqual(["0", "1"]);

		// ← с паузы — на реплику раньше, тоже мимо ♪♪.
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("First line.");
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("First line.");
		expect(await cueText(page).textContent()).not.toMatch(/[[\]()♪]|JOEY/);
	});
});

test("Netflix: галочка «Remove SDH marks» снята — пометки и говорящие видны, номера слов прежние; переживает перезагрузку панели", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openFakeNetflix(context, true, {
			watch: "1003",
			phrases: 3,
		});
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await panel.getByRole("tab", { name: "Settings" }).click();
		const toggle = panel.getByTestId("clean-sdh");
		await expect(toggle).toBeChecked();
		await toggle.uncheck();
		await waitStored(panel, { "words-ex:clean-sdh": false });

		await page.bringToFront();
		await userSeek(page, 4500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("JOEY: First line.");
		await expect(cueText(page).locator(".sdh")).toHaveText(["JOEY:"]);
		await expect(cueText(page).locator(".w")).toHaveText(["First", "line"]);

		// [door creaks] и ♪♪ по-прежнему пропускаются: навигация — по очищенным.
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("ArrowRight");
		await expectPausedAtEnd(page, 4);
		const lines = cueText(page).locator(".line");
		await expect(lines).toHaveText(["-Hi.", "-[boy 1] Hey."]);
		await expect(cueText(page).locator(".w")).toHaveText(["Hi", "Hey"]);
		await expect(
			cueText(page)
				.locator(".w")
				.evaluateAll((els) => els.map((el) => el.getAttribute("data-i"))),
		).resolves.toEqual(["0", "1"]);

		// Перезагрузка панели — галочка снята; вернули — пометки уходят на лету.
		await panel.reload();
		await panel.getByRole("tab", { name: "Settings" }).click();
		await expect(panel.getByTestId("clean-sdh")).not.toBeChecked();
		await panel.getByTestId("clean-sdh").check();
		await expect(lines).toHaveText(["– Hi.", "– Hey."]);
		await expect(cueText(page).locator(".sdh")).toHaveCount(0);
	});
});

// Этап 5: метаданные и кэш субтитров.
const controls = (page: Page, show: boolean) =>
	page.evaluate((on) => {
		const w = window as unknown as Record<string, () => void>;
		w[on ? "__showControls" : "__hideControls"]?.();
	}, show);

test("Netflix: БД — серия, следующая серия и фильм", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeNetflix(context);
		await expect
			.poll(() => readDb(context, "videos", "netflix:1001"))
			.toMatchObject({
				platform: "netflix",
				videoId: "1001",
				show: "Fake Show",
				season: 1,
				episode: 1,
				title: "Pilot",
				durationMs: 20_000,
			});
		await expect
			.poll(
				async () =>
					(await readDb(context, "tracks", "netflix:1001:en.human"))?.kind,
			)
			.toBe("human");

		await page.evaluate(() =>
			(window as unknown as { __nextEpisode(): void }).__nextEpisode(),
		);
		await expect.poll(() => logs.join("\n")).toContain("2 фраз для 1002");
		await expect
			.poll(() => readDb(context, "videos", "netflix:1002"))
			.toMatchObject({ videoId: "1002", durationMs: 20_000 });
		// Панель ещё показывает прошлую серию — её название новой серии не достаётся.
		expect(await readDb(context, "videos", "netflix:1002")).not.toHaveProperty(
			"episode",
		);
		await controls(page, false);
		await controls(page, true);
		await expect
			.poll(() => readDb(context, "videos", "netflix:1002"))
			.toMatchObject({
				show: "Fake Show",
				season: 1,
				episode: 2,
				title: "Second",
			});

		await page.close();
		await openFakeNetflix(context, true, { watch: "2001" });
		await expect
			.poll(() => readDb(context, "videos", "netflix:2001"))
			.toMatchObject({ title: "Fake Movie", durationMs: 20_000 });
		expect(await readDb(context, "videos", "netflix:2001")).not.toHaveProperty(
			"show",
		);
	});
});

test("Netflix: повторное открытие — субтитры из кэша, дорожка плеера не переключается", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const first = await openFakeNetflix(context);
		expect(await pageValue<string[]>(first.page, "__setTrackCalls")).toEqual([
			"en",
		]);
		await expect
			.poll(() => readDb(context, "tracks", "netflix:1001:en.human"))
			.not.toBeNull();
		await first.page.close();

		const { page } = await openFakeNetflix(context);
		expect(await pageValue<string[]>(page, "__setTrackCalls")).toEqual([]);
		await userSeek(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 1);
		expect(await pageValue<number>(page, "__directSeeks")).toBe(0);
	});
});

test("Netflix: из плеера в каталог и в другой фильм — кнопка и оверлей в новом плеере, трейлер каталога не берётся", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeNetflix(context);
		await page.evaluate(() =>
			(
				window as unknown as { __browseThenWatch(id: string): void }
			).__browseThenWatch("2001"),
		);
		await expect.poll(() => logs.join("\n")).toContain("5 фраз для 2001");
		expect(logs.join("\n")).not.toContain("фраз для null");
		await expect(page.locator(".watch-video #words-ex-button")).toBeVisible();
		await expect
			.poll(() =>
				page.evaluate(
					() =>
						document.querySelector("#words-ex-overlay")?.parentElement
							?.className,
				),
			)
			.toBe("watch-video");

		await page.mouse.click(5, 715);
		await userSeek(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 1);
		await expect
			.poll(() => readDb(context, "videos", "netflix:2001"))
			.toMatchObject({ title: "Fake Movie" });
		expect(
			(
				(await readDb(context, "tracks", "netflix:2001:en.human"))?.cues as
					| unknown[]
					| undefined
			)?.length,
		).toBe(5);
	});
});

test("Netflix: перевод серии в кэше; следующая серия переводится своя", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeNetflix(context);
		await expect
			.poll(async () => {
				const row = await readDb(
					context,
					"translations",
					"netflix:1001:en.human:chrome:en-ru:1",
				);
				return Object.keys((row?.byCue as object | undefined) ?? {}).length;
			})
			.toBe(5);
		expect(await translatedLines(page)).toBe(5);

		await page.evaluate(() =>
			(window as unknown as { __nextEpisode(): void }).__nextEpisode(),
		);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод netflix:1002:en.human: из кэша 0, переведено 2");
	});
});

test("Netflix: ↑ в «на слух» показывает перевод фразы", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeNetflix(context);
		await expect.poll(() => logs.join("\n")).toContain("переведено 5");
		await userSeek(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText("ru: Second line.");
		expect(await pageValue<number>(page, "__directSeeks")).toBe(0);
	});
});

test("Netflix, Э35: ↑ — прошлая фраза с переводом и та, что говорят сейчас; плееру ни одной команды, фильм идёт", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, logs } = await openFakeNetflix(context);
		const live = page.getByTestId("live");
		await expect.poll(() => logs.join("\n")).toContain("переведено 5");
		await userSeek(page, 4300);
		const seeks = (await pageValue<number[]>(page, "__apiSeeks")).length;
		await page.locator("video").evaluate((v: HTMLVideoElement) => {
			v.addEventListener("pause", () => v.setAttribute("data-paused", "1"));
		});
		await page.keyboard.press("ArrowUp");
		await expect(cueText(page)).toHaveText("First line.");
		await expect(live).toHaveText("Second line.");
		await expect(live).toHaveText("Third line.", { timeout: 10_000 });
		await expect(cueText(page)).toHaveText("First line.");
		await expect(ruText(page)).toHaveText(["ru: First line."]);
		await expect(cueText(page)).toHaveCount(0, { timeout: 10_000 });
		expect((await state(page)).ms).toBeGreaterThanOrEqual(9000 - 50);
		await expect(page.locator("video[data-paused]")).toHaveCount(0);
		expect(await pageValue<number[]>(page, "__apiSeeks")).toHaveLength(seeks);
		expect(await pageValue<number>(page, "__directSeeks")).toBe(0);
		expect(await pageValue<string[]>(page, "__siteKeys")).not.toContain(
			"ArrowUp",
		);
	});
});

test("Netflix, < и >: на 5 с через API плеера; быстрые нажатия складываются", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		await userSeek(page, 5500);
		const before = (await pageValue<number[]>(page, "__apiSeeks")).length;
		// Перемотку зрителя двойник тоже ведёт через API: считаем только свои.
		const seeks = async () =>
			(await pageValue<number[]>(page, "__apiSeeks")).slice(before);
		await page.keyboard.press("Comma");
		await expect.poll(async () => (await seeks()).length).toBe(1);
		const back = (await seeks())[0] ?? -1;
		expect(back).toBeGreaterThanOrEqual(500);
		expect(back).toBeLessThan(2500);
		await page.keyboard.press("Period");
		await page.keyboard.press("Period");
		await expect.poll(async () => (await seeks()).length).toBe(3);
		const [, first = 0, second = 0] = await seeks();
		expect(second - first).toBeGreaterThan(4999);
		expect(second - first).toBeLessThan(6000);
		expect(await pageValue<number>(page, "__directSeeks")).toBe(0);
	});
});

test("Netflix, пауза после фразы выключена: ← через API плеера, в конце фразы не встаёт", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await storeSettings(context, { "words-ex:phrase-pause": false });
		const { page } = await openFakeNetflix(context);
		await userSeek(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		// Команда плееру идёт сообщением: текст появляется чуть раньше.
		await expect
			.poll(async () => (await pageValue<number[]>(page, "__apiSeeks")).at(-1))
			.toBe(4000);
		await expect(cueText(page)).toHaveCount(0, { timeout: 10_000 });
		const { ms, paused } = await state(page);
		expect(ms).toBeGreaterThanOrEqual(7000 - 50);
		expect(paused).toBe(false);
		expect(await pageValue<number>(page, "__directSeeks")).toBe(0);
	});
});

test("Netflix: Claude переводит серию, ↑ показывает его перевод", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context);
		await chooseProvider(context, id, "anthropic", "sk-ant-e2e-0000");
		const { page, logs } = await openFakeNetflix(context);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод netflix:1001:en.human: из кэша 0, переведено 5");
		expect(api).toEqual({
			prepare: 1,
			batch: 1,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
		await userSeek(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText("claude: Second line.");
		expect(await pageValue<number>(page, "__directSeeks")).toBe(0);
	});
});

// Этап 10b: Gemini переводит серию Netflix так же, через фон.
test("Netflix: Gemini переводит серию, ↑ показывает его перевод", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeGeminiApi(context);
		await chooseProvider(context, id, "gemini", "AIza-e2e-0000");
		const { page, logs } = await openFakeNetflix(context);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод netflix:1001:en.human: из кэша 0, переведено 5");
		expect(api).toEqual({
			prepare: 1,
			batch: 1,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
		await userSeek(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText("gemini: Second line.");
		expect(await pageValue<number>(page, "__directSeeks")).toBe(0);
	});
});

// Этап 9: сеть пропала посреди перевода серии — серия переведена, запасные строки помечены.
test("Netflix: сеть пропала посреди перевода — серия переведена до конца, подпись «нет сети»; сеть вернулась — переводятся только они", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		// Пачки по 2 фразы: 3 пачки на серию.
		await context.addInitScript(() =>
			localStorage.setItem("words-ex:fake-batch-size", "2"),
		);
		const sent: string[][] = [];
		const options: FakeCloudOptions = {
			offlineAfter: 1,
			onBatch: (ids) => sent.push(ids),
		};
		await fakeClaudeApi(context, options);
		await chooseProvider(context, id, "anthropic", "sk-ant-e2e-0000");
		const { page, logs } = await openFakeNetflix(context);
		await expect
			.poll(() => logs.join("\n"), { timeout: 20_000 })
			.toMatch(
				/перевод netflix:1001:en\.human: из кэша 0, переведено [12], запасной [34],/,
			);
		const row = await readDb(
			context,
			"translations",
			"netflix:1001:en.human:anthropic:claude-haiku-5-5:3",
		);
		const byCue = (row?.byCue ?? {}) as Record<string, { fallback?: string }>;
		const spare = Object.keys(byCue).filter((k) => byCue[k]?.fallback);
		expect(Object.keys(byCue)).toHaveLength(5);
		expect(spare.length).toBe(5 - sent.flat().length);

		const [start = 0] = CUES[Number(spare[0])] ?? [];
		await userSeek(page, start + 1500);
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("ArrowUp");
		await expect(page.getByTestId("fallback-tip")).toContainText(
			"there was no network",
		);

		options.offlineAfter = undefined;
		sent.length = 0;
		logs.length = 0;
		await page.reload();
		await expect
			.poll(() => logs.join("\n"))
			.toContain(`из кэша 5, переведено ${spare.length}`);
		expect(sent.flat().sort()).toEqual([...spare].sort());
	});
});

// Этап 8: платный перевод — только после «да» (F4 «Подтверждение»).
test("Netflix: «спрашивать» — до ответа 0 запросов; «да» — Claude; автопереход спрашивает заново; «нет» — Chrome", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context);
		await chooseProvider(context, id, "anthropic", "sk-ant-e2e-0000", {
			ask: true,
		});
		const { page, logs } = await openFakeNetflix(context);
		const ask = page.locator("#words-ex-controls").getByTestId("confirm");
		await expect(ask).toContainText(
			"Translate the episode with Claude Haiku 5.5? ≈ 1K tokens",
		);
		// Над «Skip Intro»: не ниже 190 px от низа плеера.
		expect(
			await ask.evaluate((el) =>
				Number.parseFloat(getComputedStyle(el).bottom),
			),
		).toBeGreaterThanOrEqual(190);
		await page.waitForTimeout(500);
		expect(api).toEqual({
			prepare: 0,
			batch: 0,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
		expect(await translatedLines(page)).toBe(0);

		await ask.getByTestId("confirm-yes").click();
		await expect(ask).toHaveCount(0);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод netflix:1001:en.human: из кэша 0, переведено 5");
		expect(api).toEqual({
			prepare: 1,
			batch: 1,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
		// Клик по плашке до плеера не дошёл.
		expect((await state(page)).paused).toBe(false);

		// Автопереход: новая серия ждёт ответа, запросов к API нет.
		await page.evaluate(() =>
			(window as unknown as { __nextEpisode(): void }).__nextEpisode(),
		);
		await expect.poll(() => logs.join("\n")).toContain("2 фраз для 1002");
		await expect(ask).toBeVisible();
		await userSeek(page, 4500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Other episode.");
		await page.keyboard.press("ArrowUp");
		await expect(ruText(page)).toHaveText(
			"Answer the Words EX question about translation",
		);
		expect(api).toEqual({
			prepare: 1,
			batch: 1,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
		expect(await translatedLines(page)).toBe(0);

		await ask.getByTestId("confirm-no").click();
		await expect
			.poll(() => logs.join("\n"))
			.toContain("перевод netflix:1002:en.human: из кэша 0, переведено 2");
		expect(await translatedLines(page)).toBe(2);
		expect(api).toEqual({
			prepare: 1,
			batch: 1,
			lookup: 0,
			explain: 0,
			chat: 0,
		});
	});
});

test("Netflix: попап слова на паузе подсмотра; после него ← → работают через API плеера", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		await userSeek(page, 2500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("First line.");
		await expectPausedAtEnd(page, 0);
		await page
			.locator("#words-ex-overlay .w")
			.filter({ hasText: /^line$/ })
			.hover();
		const popup = page.getByTestId("word-popup");
		// Первое наведение может попасть на первую загрузку словаря в IndexedDB — секунды.
		await expect(popup).toHaveAttribute("data-state", "words", {
			timeout: 20_000,
		});
		await expect(popup).toHaveAttribute("data-word", "line");
		await expect(popup.locator(".ru-word").first()).toHaveText("верёвка");
		await page.mouse.move(5, 5);
		await expect(popup).toHaveCount(0);
		expect((await state(page)).paused).toBe(true);

		const seeks = (await pageValue<number[]>(page, "__apiSeeks")).length;
		await page.keyboard.press("ArrowRight");
		await expect(cueText(page)).toHaveText("Second line.");
		// play уходит в плеер через MAIN: сразу после → видео ещё стоит.
		await expect.poll(async () => (await state(page)).paused).toBe(false);
		await expectPausedAtEnd(page, 1);
		expect((await pageValue<number[]>(page, "__apiSeeks")).length).toBe(
			seeks + 1,
		);
	});
});

test("Netflix: клик по слову — объяснение реплики; плеер не тронут", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeClaudeApi(context);
		await chooseProvider(context, id, "anthropic", "sk-ant-e2e-0000");
		const { page } = await openFakeNetflix(context);
		await userSeek(page, 2500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("First line.");
		await expectPausedAtEnd(page, 0);
		const seeks = (await pageValue<number[]>(page, "__apiSeeks")).length;
		await page
			.locator("#words-ex-overlay .w")
			.filter({ hasText: /^line$/ })
			.click();
		await expect(page.getByTestId("explanation")).toHaveText(
			"Объяснение (line): First line.",
			{ timeout: 20_000 },
		);
		expect(api).toMatchObject({ lookup: 0, explain: 1 });
		expect((await state(page)).paused).toBe(true);
		expect((await pageValue<number[]>(page, "__apiSeeks")).length).toBe(seeks);
		expect(await pageValue<number>(page, "__directSeeks")).toBe(0);
	});
});

test("Netflix, «всегда»: наведение на субтитры — пауза, уход — дальше; через API плеера", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		await setPower(page, true, "always");
		await userSeek(page, 4200);
		await expect(cueText(page)).toHaveText("Second line.");
		await expect.poll(async () => (await state(page)).paused).toBe(false);
		const box = await page.getByTestId("cue").boundingBox();
		if (!box) throw new Error("нет плашки");
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
			steps: 5,
		});
		await expect.poll(async () => (await state(page)).paused).toBe(true);
		await page.mouse.move(5, 5, { steps: 5 });
		await expect.poll(async () => (await state(page)).paused).toBe(false);
		// Пауза и play наведения — не «внешние»: фраза видна, режим «всегда» на месте.
		await expect(cueText(page)).toHaveText("Second line.");
	});
});

// Низ плашки над низом плеера и верх панели над ним, px; панели нет — `null`.
const cueAndControls = (page: Page) =>
	page.evaluate(() => {
		const root = document
			.querySelector(".watch-video")
			?.getBoundingClientRect();
		const cue = document
			.getElementById("words-ex-overlay")
			?.shadowRoot?.querySelector(".cue")
			?.getBoundingClientRect();
		const panel = document
			.querySelector(".watch-video--bottom-controls-container")
			?.firstElementChild?.getBoundingClientRect();
		if (!root || !cue) return null;
		return {
			cue: Math.round(root.bottom - cue.bottom),
			panel: panel ? Math.round(root.bottom - panel.top) : null,
			height: Math.round(root.height),
		};
	});

test("Netflix: субтитры над панелью, пока она на экране; Netflix убрал панель — опускаются на место", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		await userSeek(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expect
			.poll(async () => {
				const at = await cueAndControls(page);
				return at?.panel ? at.cue - at.panel : null;
			})
			.toBeGreaterThan(0);
		await page.evaluate(() =>
			(window as unknown as { __hideControls(): void }).__hideControls(),
		);
		// Без панели — на своём месте: 8 % высоты плеера.
		await expect
			.poll(async () => {
				const at = await cueAndControls(page);
				return at && at.panel === null
					? Math.abs(at.cue - at.height * 0.08)
					: null;
			})
			.toBeLessThan(2);
		await page.evaluate(() =>
			(window as unknown as { __showControls(): void }).__showControls(),
		);
		await expect
			.poll(async () => {
				const at = await cueAndControls(page);
				return at?.panel ? at.cue - at.panel : null;
			})
			.toBeGreaterThan(0);
	});
});

test("Netflix: идиома подчёркнута, наведение на её слово — всё выражение; плеер не тронут", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await fakeClaudeApi(context);
		await chooseProvider(context, id, "anthropic", "sk-ant-e2e-0000");
		const { page } = await openFakeNetflix(context);
		await userSeek(page, 2500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("First line.");
		await expectPausedAtEnd(page, 0);
		const seeks = (await pageValue<number[]>(page, "__apiSeeks")).length;
		// Перевод серии приходит позже кадра: идиома появляется, когда он готов.
		await expect(page.locator("#words-ex-overlay .w[data-idiom]")).toHaveText(
			["First", "line"],
			{ timeout: 20_000 },
		);
		await expect(page.locator("#words-ex-overlay .idiom")).toHaveCount(1);
		await page
			.locator("#words-ex-overlay .w")
			.filter({ hasText: /^line$/ })
			.hover();
		const idiom = page.getByTestId("idiom");
		await expect(idiom.locator(".idiom-expr")).toHaveText("First line", {
			timeout: 20_000,
		});
		await expect(idiom.locator(".idiom-meaning")).toHaveText("идиома");
		expect((await state(page)).paused).toBe(true);
		expect((await pageValue<number[]>(page, "__apiSeeks")).length).toBe(seeks);
	});
});

test("Netflix: выделение двух слов — попап словосочетания; плеер не тронут", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		await userSeek(page, 2500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("First line.");
		await expectPausedAtEnd(page, 0);
		const seeks = (await pageValue<number[]>(page, "__apiSeeks")).length;
		const words = page.locator("#words-ex-overlay .w");
		const a = await words.filter({ hasText: /^First$/ }).boundingBox();
		const b = await words.filter({ hasText: /^line$/ }).boundingBox();
		if (!a || !b) throw new Error("нет слов");
		await page.mouse.move(a.x + 2, a.y + a.height / 2);
		await page.mouse.down();
		await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2, { steps: 6 });
		await page.mouse.up();
		const popup = page.getByTestId("word-popup");
		await expect(popup).toHaveAttribute("data-phrase", "");
		await expect(popup).toHaveAttribute("data-word", "First line");
		await expect(popup).not.toHaveAttribute("data-state", "loading", {
			timeout: 20_000,
		});
		expect((await state(page)).paused).toBe(true);
		expect((await pageValue<number[]>(page, "__apiSeeks")).length).toBe(seeks);
		expect(await pageValue<number>(page, "__directSeeks")).toBe(0);
	});
});

test("Netflix: «+ в слова» на паузе подсмотра — слово сохранено, плеер не тронут; в другой реплике «уже есть: S01E01»", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		// Метка серии берётся из БД: ждём метаданные.
		await expect
			.poll(() => readDb(context, "videos", "netflix:1001"))
			.toMatchObject({ show: "Fake Show", season: 1, episode: 1 });
		await userSeek(page, 2500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("First line.");
		await expectPausedAtEnd(page, 0);
		const line = page
			.locator("#words-ex-overlay .w")
			.filter({ hasText: /^line$/ });
		const popup = page.getByTestId("word-popup");
		await line.hover();
		await expect(popup).toHaveAttribute("data-state", "words", {
			timeout: 20_000,
		});
		await page.getByTestId("word-add").click();
		await expect(page.getByTestId("word-added")).toBeVisible();
		expect(await readWords(context)).toHaveLength(1);
		expect((await readWords(context))[0]).toMatchObject({
			videoKey: "netflix:1001",
			term: "line",
			example: "First line.",
		});
		expect(await pageValue<number>(page, "__playerClicks")).toBe(0);
		expect((await state(page)).paused).toBe(true);

		await page.keyboard.press("ArrowRight");
		await expect(cueText(page)).toHaveText("Second line.");
		await line.hover();
		await expect(page.getByTestId("word-added")).toBeVisible();
	});
});

test("Netflix: после автоперехода прошлая серия выбирается в панели, правка работает", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, logs } = await openFakeNetflix(context);
		await expect
			.poll(() => readDb(context, "videos", "netflix:1001"))
			.toMatchObject({ show: "Fake Show", season: 1, episode: 1 });
		await userSeek(page, 2500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("First line.");
		await page
			.locator("#words-ex-overlay .w")
			.filter({ hasText: /^line$/ })
			.hover();
		await page.getByTestId("word-add").click({ timeout: 20_000 });
		await expect(page.getByTestId("word-added")).toBeVisible();
		await page.mouse.move(5, 5);

		const panel = await openEpisodePanel(context, id, "netflix:1001");
		await expect(panel.getByTestId("word-term")).toHaveText("line");
		await page.bringToFront();
		await page.evaluate(() =>
			(window as unknown as { __nextEpisode(): void }).__nextEpisode(),
		);
		await expect.poll(() => logs.join("\n")).toContain("2 фраз для 1002");

		await expect(panel.getByTestId("words-empty")).toBeVisible();
		await panel.getByTestId("episode-picker").selectOption("netflix:1001");
		await expect(panel.getByTestId("word-term")).toHaveText("line");
		await panel.getByTestId("word-edit").click();
		await panel.getByTestId("word-meaning-input").fill("реплика");
		await panel.getByTestId("word-meaning-input").press("Enter");
		await expect(panel.getByTestId("word-meaning")).toHaveText("реплика");
		await panel.getByTestId("episode-picker").selectOption("");
		await expect(panel.getByTestId("words-empty")).toBeVisible();
	});
});

test("Netflix: дневник считает ← и ↓", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		await userSeek(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 1);
		await page.keyboard.press("ArrowDown");
		await expect.poll(async () => (await readPeeks(context))[0]?.count).toBe(2);
		await expectPausedAtEnd(page, 1);
		const rows = await readPeeks(context);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			text: "Second line.",
			videoKey: "netflix:1001",
		});
	});
});

test("Netflix: «Проиграть» — только через API плеера", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openFakeNetflix(context);
		await userSeek(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 1);
		await page.keyboard.press("Space");
		await expect(cueText(page)).toHaveCount(0);
		const panel = await openEpisodePanel(context, id, "netflix:1001");
		await page.bringToFront();

		await panel.getByTestId("peek-play").click();
		await expect(cueText(page)).toHaveText("Second line.");
		expect(
			Math.abs(
				((await pageValue<number[]>(page, "__apiSeeks")).at(-1) ?? 0) - 4000,
			),
		).toBeLessThanOrEqual(150);
		await expectPausedAtEnd(page, 1);
		expect(await pageValue<number>(page, "__directSeeks")).toBe(0);
	});
});

test("Netflix: после автоперехода дневник прошлой серии открыт, «Проиграть» погашена", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, logs } = await openFakeNetflix(context);
		await userSeek(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		const panel = await openEpisodePanel(context, id, "netflix:1001");
		await expect(panel.getByTestId("peek-row")).toHaveCount(1);
		await page.bringToFront();
		await page.evaluate(() =>
			(window as unknown as { __nextEpisode(): void }).__nextEpisode(),
		);
		await expect.poll(() => logs.join("\n")).toContain("2 фраз для 1002");

		await expect(panel.getByTestId("peeks-empty")).toBeVisible();
		await panel.getByTestId("episode-picker").selectOption("netflix:1001");
		await expect(panel.getByTestId("peek-text")).toHaveText("Second line.");
		await expect(panel.getByTestId("peek-play")).toBeDisabled();
		await panel.getByTestId("peek-selected").uncheck();
		await expect
			.poll(async () => (await readPeeks(context))[0]?.selected)
			.toBe(false);
		await panel.getByTestId("episode-picker").selectOption("");
		await expect(panel.getByTestId("peeks-empty")).toBeVisible();
	});
});

test("Netflix: прошлая серия после автоперехода — её слова и фразы в панели; плеер не тронут", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, logs } = await openFakeNetflix(context);
		await expect
			.poll(() => readDb(context, "videos", "netflix:1001"))
			.toMatchObject({ show: "Fake Show", season: 1, episode: 1 });
		await userSeek(page, 2500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("First line.");
		await page
			.locator("#words-ex-overlay .w")
			.filter({ hasText: /^line$/ })
			.hover();
		await page.getByTestId("word-add").click({ timeout: 20_000 });
		await expect(page.getByTestId("word-added")).toBeVisible();
		await page.mouse.move(5, 5);
		// Вторая реплика без слова — фраза-карточка.
		await page.keyboard.press("Space");
		await userSeek(page, 5500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("Second line.");
		await expectPausedAtEnd(page, 1);

		const panel = await openEpisodePanel(context, id, "netflix:1001");
		await page.bringToFront();
		await page.evaluate(() =>
			(window as unknown as { __nextEpisode(): void }).__nextEpisode(),
		);
		await expect.poll(() => logs.join("\n")).toContain("2 фраз для 1002");

		await panel.bringToFront();
		await panel.getByTestId("episode-picker").selectOption("netflix:1001");
		await expect(panel.getByTestId("words-title")).toHaveText("Words 1");
		await expect(panel.getByTestId("peeks-title")).toHaveText(
			"Missed by ear 2",
		);
		expect(await pageValue<number>(page, "__directSeeks")).toBe(0);
	});
});

test("запись звука на двойнике Netflix: перемотки — командами плеера", async () => {
	await withExtension(
		BUILD_DIR,
		async (context, id) => {
			const { page } = await openFakeNetflix(context);
			for (const i of [0, 1]) {
				const [start, end] = CUES[i] ?? [0, 0];
				await userSeek(page, (start + end) / 2 + 400);
				await page.keyboard.press("ArrowLeft");
				await expectPausedAtEnd(page, i);
			}
			await useTone(context);
			const panel = await openEpisodePanel(context, id, "netflix:1001");
			await expect(panel.getByTestId("collect-button")).toBeEnabled({
				timeout: 10_000,
			});
			await panel.getByTestId("collect-button").click();
			await page.bringToFront();
			await expect
				.poll(async () => (await readAudio(context)).length, {
					timeout: 60_000,
				})
				.toBe(2);
			expect(await pageValue<number>(page, "__directSeeks")).toBe(0);
		},
		"",
		AUTOPLAY,
	);
});

test("Netflix: слово из импорта Words зелёное; плеер не тронут", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await importKnownPack(panel, wordsPack([{ term: "line" }]));
		const { page } = await openFakeNetflix(context);
		await expect
			.poll(() => readDb(context, "videos", "netflix:1001"))
			.toMatchObject({ show: "Fake Show", season: 1, episode: 1 });
		await page.bringToFront();
		await userSeek(page, 2500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("First line.");
		await expect(page.locator("#words-ex-overlay .w[data-saved]")).toHaveText([
			"line",
		]);
		expect(await pageValue<number>(page, "__playerClicks")).toBe(0);
	});
});

// Конец серии (27j): Netflix показал «Следующая серия» — плашка записи сразу, справа над ней.
test("Netflix: кнопка «Следующая серия» — сразу значок записи справа посередине; наведение раскрывает и держит паузу", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page } = await openFakeNetflix(context);
		await userSeek(page, 2500);
		await page.keyboard.press("ArrowLeft");
		await expect(cueText(page)).toHaveText("First line.");
		const prompt = page.getByTestId("audio-prompt");
		await page.waitForTimeout(1500);
		await expect(prompt).toHaveCount(0);
		// Кнопка Netflix в правом нижнем углу плеера, как на живом сайте.
		await page.evaluate(() => {
			const button = document.createElement("button");
			button.dataset.uia = "next-episode-seamless-button";
			button.textContent = "Next Episode";
			Object.assign(button.style, {
				position: "absolute",
				right: "3%",
				bottom: "15%",
				zIndex: "100",
			});
			document.querySelector(".watch-video")?.append(button);
		});
		await page.keyboard.press("Space");
		await expect(prompt).toContainText("Save audio for 1 phrase to Words?", {
			timeout: 10_000,
		});
		const ours = await prompt.boundingBox();
		const theirs = await page
			.locator('[data-uia="next-episode-seamless-button"]')
			.boundingBox();
		const player = await page.locator(".watch-video").boundingBox();
		if (!ours || !theirs || !player)
			throw new Error("нет значка, кнопки или плеера");
		// Значок записи (Л6c): свёрнут, справа посередине плеера, выше кнопок Netflix.
		await expect(prompt).toHaveAttribute("data-open", "false");
		await expect(page.getByTestId("audio-prompt-count")).toHaveText("1");
		expect(
			Math.abs(ours.y + ours.height / 2 - (player.y + player.height / 2)),
		).toBeLessThan(3);
		expect(ours.x + ours.width).toBeGreaterThan(player.x + player.width - 60);
		expect(ours.y + ours.height).toBeLessThan(theirs.y);
		// Мышь над плашкой — видео стоит, ушла — играет.
		await page.keyboard.press("Space");
		await prompt.hover();
		await expect(prompt).toHaveAttribute("data-open", "true");
		await expect.poll(async () => (await state(page)).paused).toBe(true);
		await page.mouse.move(5, 5);
		await expect.poll(async () => (await state(page)).paused).toBe(false);
	});
});

// Просьба оценить (этап 37c): на Netflix видео не кончается — следующая серия включается сама.
test("Э37c: Netflix показал «Следующая серия» — звёздочка; наведение держит паузу; «Don’t ask again» — навсегда", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await storeSettings(context, {
			"words-ex:rate": {
				videos: Array.from({ length: 10 }, (_, i) => `netflix:${i}`),
				next: 10,
				shown: 0,
				done: false,
			},
		});
		const { page } = await openFakeNetflix(context);
		const star = page.getByTestId("rate-prompt");
		await page.waitForTimeout(2500);
		await expect(star).toHaveCount(0);
		await page.evaluate(() => {
			const button = document.createElement("button");
			button.dataset.uia = "next-episode-seamless-button";
			button.textContent = "Next Episode";
			document.querySelector(".watch-video")?.append(button);
		});
		await expect(star).toBeVisible();
		await page.keyboard.press("Space");
		await expect.poll(async () => (await state(page)).paused).toBe(false);
		await star.hover();
		await expect.poll(async () => (await state(page)).paused).toBe(true);
		await page.getByTestId("rate-never").click();
		await expect(star).toHaveCount(0);
		await expect.poll(async () => (await state(page)).paused).toBe(false);
		await page.waitForTimeout(2500);
		await expect(star).toHaveCount(0);
	});
});

// Блок Я, этап Я2b: язык видео на Netflix (F17). Серия 1004 — в netflix-page.html: оригинал немецкий,
// звучит английский дубляж (`?audio=de` — оригинал), немецкие субтитры — только CC.
const LEARNING = "words-ex:learning";
const videoLang = (panel: Page) => panel.getByTestId("video-lang");
const pickVideoLang = async (panel: Page, code: string) => {
	await videoLang(panel).click();
	await panel.getByTestId(`video-lang-${code}`).click();
};
const deReady = "5 фраз для 1004 (netflix:1004:de.cc)";
const enReady = "5 фраз для 1004 (netflix:1004:en.human)";

async function peekCue(page: Page, text: string) {
	await userSeek(page, 2500);
	await page.keyboard.press("ArrowLeft");
	await expect(cueText(page)).toHaveText(text);
}

test("Я2b, Я3: звучит немецкий оригинал — немецкие CC сами; переводит Chrome de→ru", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await storeSettings(context, { [LEARNING]: ["de", "en"] });
		const { page } = await openFakeNetflix(context, true, {
			watch: "1004",
			query: "?audio=de",
			ready: deReady,
		});
		expect(await pageValue<string[]>(page, "__setTrackCalls")).toEqual([
			"de-cc",
		]);
		await peekCue(page, "Erste Zeile.");
		const panel = await openEpisodePanel(context, id, "netflix:1004");
		await expect(panel.getByTestId("episode-subtitles")).toHaveText(
			"5 lines, de.cc",
		);
		await expect(videoLang(panel)).toHaveText("Auto (German)");
		await expect(panel.getByTestId("episode-translation")).toHaveText(
			"Chrome: 5 of 5 — done",
		);
		const row = await readDb(
			context,
			"translations",
			"netflix:1004:de.cc:chrome:de-ru:1",
		);
		expect(Object.keys(row?.byCue ?? {})).toHaveLength(5);
	});
});

test("Я4a: ключ Gemini, немецкий оригинал — переводит Gemini de→ru", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const api = await fakeGeminiApi(context);
		await chooseProvider(context, id, "gemini", "AIza-e2e-0000");
		await storeSettings(context, { [LEARNING]: ["de", "en"] });
		await openFakeNetflix(context, true, {
			watch: "1004",
			query: "?audio=de",
			ready: deReady,
		});
		const panel = await openEpisodePanel(context, id, "netflix:1004");
		await expect(panel.getByTestId("episode-translation")).toHaveText(
			"Gemini 3.5 Flash-Lite: 5 of 5 — done",
		);
		const row = await readDb(
			context,
			"translations",
			"netflix:1004:de.cc:gemini:gemini-3.5-flash-lite:1:ru",
		);
		expect(Object.keys(row?.byCue ?? {})).toHaveLength(5);
		expect(api.systems.every((s) => s.includes("German"))).toBe(true);
	});
});

test("Я2b: звучит дубляж — английская и подсказка об оригинале; сменили озвучку — немецкие CC", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await storeSettings(context, { [LEARNING]: ["de", "en"] });
		const { page, logs } = await openFakeNetflix(context, true, {
			watch: "1004",
			ready: enReady,
		});
		await peekCue(page, "First line.");
		const panel = await openEpisodePanel(context, id, "netflix:1004");
		await expect(videoLang(panel)).toHaveText("Auto (English)");
		await expect(panel.getByTestId("video-lang-original")).toHaveText(
			"Original audio is available (German) — switch to it in the player settings",
		);
		logs.length = 0;
		await page.evaluate(() =>
			(window as unknown as { __setAudio(l: string): void }).__setAudio("de"),
		);
		await expect.poll(() => logs.join("\n")).toContain(deReady);
		expect((await pageValue<string[]>(page, "__setTrackCalls")).at(-1)).toBe(
			"de-cc",
		);
		await peekCue(page, "Erste Zeile.");
		await expect(videoLang(panel)).toHaveText("Auto (German)");
		await expect(panel.getByTestId("video-lang-original")).toHaveCount(0);
	});
});

test("Я2b: язык меняется в панели и помнится после перезагрузки; «Авто» возвращает", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await storeSettings(context, { [LEARNING]: ["de", "en"] });
		const { page, logs } = await openFakeNetflix(context, true, {
			watch: "1004",
			ready: enReady,
		});
		const panel = await openEpisodePanel(context, id, "netflix:1004");
		logs.length = 0;
		await pickVideoLang(panel, "de");
		await expect(videoLang(panel)).toHaveText("German");
		await expect.poll(() => logs.join("\n")).toContain(deReady);
		await peekCue(page, "Erste Zeile.");
		await waitStored(panel, {
			"words-ex:video-langs": {
				"netflix:1004": { lang: "de", at: expect.any(Number) },
			},
		});

		logs.length = 0;
		await page.reload();
		await expect.poll(() => logs.join("\n")).toContain(deReady);
		await peekCue(page, "Erste Zeile.");
		await expect(videoLang(panel)).toHaveText("German");
		await videoLang(panel).click();
		await panel.getByTestId("video-lang-auto").click();
		await expect(videoLang(panel)).toHaveText("Auto (English)");
		await expect.poll(() => logs.join("\n")).toContain(enReady);
		await peekCue(page, "First line.");
	});
});

test("Я2b: звучит не изучаемый язык — «нет субтитров на ваших языках», выбор в панели открывает их", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, logs } = await openFakeNetflix(context, true, {
			watch: "1004",
			query: "?audio=de",
			ready: "нет подходящих субтитров для 1004",
		});
		await expect(
			page.locator("#words-ex-controls").getByTestId("flash"),
		).toHaveText(
			"Words EX: no subtitles in your languages — pick the video language in the Words EX panel",
		);
		expect(await pageValue<string[]>(page, "__setTrackCalls")).toEqual([]);
		const panel = await openEpisodePanel(context, id, "netflix:1004");
		await expect(videoLang(panel)).toHaveText("Auto (none)");
		await pickVideoLang(panel, "de");
		await expect.poll(() => logs.join("\n")).toContain(deReady);
		await peekCue(page, "Erste Zeile.");
	});
});
