import { resolve } from "node:path";
import {
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import {
	englishLeaks,
	layoutProblems,
	readDb,
	storeSettings,
	untranslatedEnglish,
	waitStored,
	withExtension,
} from "./helpers";

// Знакомство после установки (этап 37b).

const BUILD_DIR = resolve(".output/chrome-mv3");
const SHOTS = resolve(".output/e2e-shots/37");
const GEMINI = "https://generativelanguage.googleapis.com/**";

test.setTimeout(120_000);

async function openWelcome(context: BrowserContext, id: string, start = true) {
	const page = await context.newPage();
	await page.setViewportSize({ width: 1280, height: 760 });
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") errors.push(message.text());
	});
	await page.goto(`chrome-extension://${id}/welcome.html`);
	if (start) await page.getByTestId("welcome-start").click();
	return { page, errors };
}

const hint = (page: Page) => page.getByTestId("welcome-hint");

/** Ждём задание `id`, ещё не выполненное. */
async function task(page: Page, id: string) {
	const card = page.locator(
		`[data-testid=welcome-hint][data-task="${id}"]:not([data-ok])`,
	);
	await expect(card).toBeVisible({ timeout: 10_000 });
}
const passed = (page: Page, id: string) =>
	expect(
		page.locator(`[data-testid=welcome-hint][data-task="${id}"][data-ok]`),
	).toBeVisible();

async function press(page: Page, id: string, key: string) {
	await task(page, id);
	await page.keyboard.press(key);
	await passed(page, id);
}
const next = (page: Page) => page.getByTestId("welcome-next").click();
const word = (page: Page, i: number) =>
	page.locator(`#words-ex-overlay .lines .w[data-i="${i}"]`);
async function centre(target: Locator) {
	const box = await target.boundingBox();
	if (!box) throw new Error("цели нет на экране");
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
const shot = (page: Page, name: string) =>
	page.screenshot({ path: `${SHOTS}/${name}.png` });

test("Э37: все шаги проходятся клавишами и мышью, лишние клавиши не мешают", async () => {
	// 23 задания, после каждого — галочка на пару секунд.
	test.setTimeout(180_000);
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, errors } = await openWelcome(context, id, false);
		await shot(page, "00-hero");
		await page.getByTestId("welcome-start").click();
		const modes = page.getByTestId("welcome-modes");

		// 1. «Всегда»: лишняя клавиша не засчитывается и не ломает.
		await task(page, "always");
		await expect(modes).toHaveAttribute("data-mode", "off");
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("Space");
		await task(page, "always");
		await page.waitForTimeout(700);
		await shot(page, "01-always");
		await page.locator("#words-ex-button").click();
		await passed(page, "always");
		await expect(modes).toHaveAttribute("data-mode", "always");
		await press(page, "walk", "ArrowRight");
		await press(page, "again", "ArrowDown");
		await task(page, "blur");
		await page.waitForTimeout(500);
		await shot(page, "02-blur");
		await page.mouse.move(
			...(Object.values(await centre(page.getByTestId("translation"))) as [
				number,
				number,
			]),
		);
		await passed(page, "blur");

		// 2. Слова: «+» и протяжка с долгим удержанием — плашка на месте.
		await task(page, "plus");
		await word(page, 7).hover();
		await page.waitForTimeout(500);
		await shot(page, "03-plus");
		await page.getByTestId("word-add").click();
		await passed(page, "plus");
		await task(page, "phrase");
		const cue = page.getByTestId("cue");
		const before = await cue.boundingBox();
		const [from, to] = [
			await centre(word(page, 1)),
			await centre(word(page, 2)),
		];
		await page.mouse.move(from.x, from.y);
		await page.mouse.down();
		await page.waitForTimeout(600);
		await page.mouse.move(to.x, to.y, { steps: 8 });
		await page.mouse.up();
		await passed(page, "phrase");
		await page.waitForTimeout(400);
		await shot(page, "04-phrase");
		expect((await cue.boundingBox())?.x).toBeCloseTo(before?.x ?? 0, 0);

		// 3. «На слух».
		await task(page, "hear");
		await page.keyboard.press("KeyE");
		await passed(page, "hear");
		await expect(modes).toHaveAttribute("data-mode", "hear");
		await page.waitForTimeout(500);
		await shot(page, "05-hear");
		await next(page);
		await press(page, "back", "ArrowLeft");
		await expect(cue).toBeVisible();
		await press(page, "tr", "ArrowUp");
		await expect(page.getByTestId("translation")).toHaveAttribute(
			"data-look",
			"open",
		);
		await press(page, "go", "Space");
		await expect(cue).toHaveCount(0);

		// 4. Без остановки.
		await press(page, "up", "ArrowUp");
		await expect(page.getByTestId("live")).toBeVisible();
		await page.waitForTimeout(500);
		await shot(page, "06-up");
		await press(page, "down", "ArrowDown");
		await press(page, "skip", "Period");

		// 5. Режимы по кругу.
		await press(page, "off", "KeyE");
		await expect(modes).toHaveAttribute("data-mode", "off");
		await press(page, "on", "KeyE");
		await expect(modes).toHaveAttribute("data-mode", "always");
		await next(page);

		// 6. ИИ: ответы — заготовки.
		await task(page, "ai");
		await word(page, 3).click();
		await passed(page, "ai");
		await task(page, "ask");
		await page.waitForTimeout(1500);
		await shot(page, "07-ask");
		await page.getByTestId("explanation-text").click();
		await page.getByTestId("chat-input").fill("Why?");
		await page.keyboard.press("Enter");
		await passed(page, "ask");
		await next(page);

		// 7. Ключ — пропускаем.
		await expect(page.getByTestId("welcome-key")).toBeVisible();
		await page.waitForTimeout(900);
		await shot(page, "08-key");
		await page.getByTestId("welcome-key-next").click();

		// 8. Вид субтитров.
		await task(page, "menu");
		await word(page, 4).click({ button: "right" });
		await passed(page, "menu");
		await task(page, "tune");
		await page.waitForTimeout(500);
		await shot(page, "09-tune");
		await page.getByTestId("style-plate-black").click();
		await passed(page, "tune");
		await next(page);
		await task(page, "move");
		await expect(page.getByTestId("style-menu")).toHaveCount(0);
		const ru = await centre(page.getByTestId("translation"));
		await page.mouse.move(ru.x, ru.y);
		await page.mouse.down();
		await page.mouse.move(ru.x - 60, ru.y - 90, { steps: 8 });
		await page.mouse.up();
		await passed(page, "move");
		await task(page, "edge");
		const edge = await centre(page.getByTestId("cue-edge-r"));
		await page.mouse.move(edge.x, edge.y);
		await page.mouse.down();
		await page.mouse.move(edge.x + 70, edge.y, { steps: 8 });
		await page.mouse.up();
		await passed(page, "edge");

		// 9. Панель: о себе она сообщает сама.
		await task(page, "panel");
		await page.waitForTimeout(500);
		await shot(page, "10-panel");
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await page.bringToFront();
		await passed(page, "panel");
		await panel.getByRole("tab", { name: "Settings" }).click();
		await page.bringToFront();
		await task(page, "settings").catch(() => {});
		await passed(page, "settings");
		await next(page);
		await expect(page.getByTestId("welcome-end")).toBeVisible();
		await page.waitForTimeout(700);
		await shot(page, "11-end");
		await expect(page.getByTestId("welcome-connect")).toBeVisible();
		expect(errors).toEqual([]);

		// Вид сохранён по-настоящему, а режим сайтов, слова и дневник не тронуты.
		const stored = await panel.evaluate(async () => {
			const { chrome } = globalThis as unknown as {
				chrome: {
					storage: { local: { get(): Promise<Record<string, unknown>> } };
				};
			};
			return chrome.storage.local.get();
		});
		expect(stored["words-ex:subtitle-style"]).toMatchObject({ plate: "black" });
		expect(stored["words-ex:power"]).toBeUndefined();
		expect(stored["words-ex:words-at"]).toBeUndefined();
		expect(stored["words-ex:peeks-at"]).toBeUndefined();
		expect(await readDb(context, "videos", "welcome:demo")).toBeNull();
	});
});

/** Событие установки: у каждого теста новый профиль, поэтому настоящее в E2E-сборке выключено. */
async function install(
	context: BrowserContext,
	reason: string,
	browserLang: string,
	accepted: string[],
) {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	await worker.evaluate(
		(args) =>
			(
				globalThis as unknown as {
					wordsExInstalled(...args: unknown[]): Promise<void>;
				}
			).wordsExInstalled(...args),
		[reason, browserLang, accepted],
	);
}
const welcomePages = (context: BrowserContext) =>
	context.pages().filter((p) => p.url().endsWith("/welcome.html"));

test("Э37: новая установка открывает знакомство на языке человека, язык меняется на месте", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		// Обновление ничего не открывает и языки не трогает.
		await install(context, "update", "fr", []);
		expect(welcomePages(context)).toHaveLength(0);

		const opened = context.waitForEvent("page");
		await install(context, "install", "en-US", ["en-US", "en", "fr-CA"]);
		const page = await opened;
		await page.waitForURL(/welcome\.html$/);
		await expect(page.getByTestId("welcome-start")).toHaveText("Commencer");
		await waitStored(page, {
			"words-ex:ui-lang": "fr",
			"words-ex:meanings": "fr",
		});

		// Другой язык — сразу везде: и текст страницы, и перевод в ролике.
		await page.getByTestId("welcome-language").click();
		await page.getByRole("option", { name: "Deutsch" }).click();
		await expect(page.getByTestId("welcome-start")).toHaveText("Start");
		await expect(page.locator("html")).toHaveAttribute("lang", "de");
		await waitStored(page, {
			"words-ex:ui-lang": "de",
			"words-ex:meanings": "de",
		});
		await page.getByTestId("welcome-start").click();
		await task(page, "always");
		await page.keyboard.press("KeyE");
		await expect(page.getByTestId("translation")).toContainText(
			"Wir haben die Stadt vor Sonnenaufgang verlassen.",
		);

		// Повторная установка поверх своих настроек их не трогает.
		await install(context, "install", "es", []);
		await waitStored(page, {
			"words-ex:ui-lang": "de",
			"words-ex:meanings": "de",
		});
	});
});

test("Э37: ключ Gemini проверяется бесплатным запросом, неверный не сохраняется", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const seen: { url: string; key: string | undefined }[] = [];
		let answer: number | "offline" = 400;
		await context.route(GEMINI, (route) => {
			const request = route.request();
			seen.push({
				url: request.url(),
				key: request.headers()["x-goog-api-key"],
			});
			return answer === "offline"
				? route.abort()
				: route.fulfill({ status: answer, json: {} });
		});
		const { page } = await openWelcome(context, id);
		await page.getByTestId("welcome-step-7").click();
		await expect(page.getByTestId("welcome-key-page")).toHaveAttribute(
			"href",
			"https://aistudio.google.com/apikey",
		);
		const state = page.getByTestId("welcome-key-state");
		const check = page.getByTestId("welcome-key-check");
		await check.click();
		await expect(state).toHaveAttribute("data-state", "empty");
		expect(seen).toHaveLength(0);

		const input = page.getByTestId("welcome-key-input");
		await input.fill("wrong-key");
		await input.press("Enter");
		await expect(state).toHaveAttribute("data-state", "bad");
		answer = "offline";
		await check.click();
		await expect(state).toHaveAttribute("data-state", "offline");
		await waitStored(page, {});
		const saved = () =>
			page.evaluate(async () => {
				const { chrome } = globalThis as unknown as {
					chrome: {
						storage: { local: { get(): Promise<Record<string, unknown>> } };
					};
				};
				const all = await chrome.storage.local.get();
				return [
					all["words-ex:gemini-key"],
					all["words-ex:provider"],
					all["words-ex:gemini-free"],
				];
			});
		expect(await saved()).toEqual([undefined, undefined, undefined]);

		answer = 200;
		await input.fill("  right-key ");
		await check.click();
		await expect(state).toHaveAttribute("data-state", "ok");
		expect(await saved()).toEqual(["right-key", "gemini", true]);
		expect(seen.at(-1)?.key).toBe("right-key");
		for (const { url } of seen) {
			expect(url).toContain("/v1beta/models?");
			expect(url).not.toContain("key=");
		}

		// Ключ есть — напоминания в конце нет, а «Настройки» не предлагают его получить.
		await page.getByTestId("welcome-key-next").click();
		await task(page, "menu");
		await page.getByTestId("welcome-skip").click();
		await page.getByTestId("welcome-skip").click();
		await expect(page.getByTestId("welcome-end")).toBeVisible();
		await expect(page.getByTestId("welcome-connect")).toHaveCount(0);
	});
});

test("Э37: шаги пропускаются и проходятся заново, из панели знакомство открывается снова", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, errors } = await openWelcome(context, id, false);
		// «Не сейчас» — сразу последний экран, оттуда можно вернуться за ключом.
		await page.getByTestId("welcome-later").click();
		await page.getByTestId("welcome-connect").click();
		await expect(page.getByTestId("welcome-key")).toBeVisible();

		// Шаг начали и бросили посередине: следующий начинается со своего режима.
		await page.getByTestId("welcome-step-4").click();
		await press(page, "up", "ArrowUp");
		await expect(page.getByTestId("live")).toBeVisible();
		await page.getByTestId("welcome-step-1").click();
		await task(page, "always");
		await expect(page.getByTestId("live")).toHaveCount(0);
		await expect(page.getByTestId("welcome-modes")).toHaveAttribute(
			"data-mode",
			"off",
		);
		await press(page, "always", "KeyE");

		// Снова четвёртый — с первого задания; ждать на нём можно сколько угодно.
		await page.getByTestId("welcome-step-4").click();
		await press(page, "up", "ArrowUp");
		await task(page, "down");
		await page.waitForTimeout(12_000);
		await press(page, "down", "ArrowDown");

		// Все шаги подряд «Пропустить» — до конца.
		await page.getByTestId("welcome-step-1").click();
		for (let i = 0; i < 9; i++) await page.getByTestId("welcome-skip").click();
		await expect(page.getByTestId("welcome-end")).toBeVisible();
		await page.getByTestId("welcome-again").click();
		await expect(page.getByTestId("welcome-hero")).toBeVisible();
		expect(errors).toEqual([]);

		await storeSettings(context, { "words-ex:provider": "gemini" });
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await panel.getByRole("tab", { name: "Settings" }).click();
		await expect(
			panel.getByTestId("gemini-help").getByRole("link"),
		).toHaveAttribute("href", "https://aistudio.google.com/apikey");
		const opened = context.waitForEvent("page");
		await panel.getByTestId("about-welcome").click();
		await (await opened).waitForURL(/welcome\.html$/);
	});
});

for (const lang of ["de", "fi", "ja", "ar"] as const)
	test(`Э37: знакомство на ${lang} — без английских строк, подсказки на месте`, async () => {
		const english = untranslatedEnglish(lang);
		await withExtension(BUILD_DIR, async (context, id) => {
			await storeSettings(context, {
				"words-ex:ui-lang": lang,
				"words-ex:meanings": lang,
			});
			const { page } = await openWelcome(context, id, false);
			await page.setViewportSize({ width: 1100, height: 660 });
			// На одном языке — ещё и без анимаций: ход тот же.
			if (lang === "de") await page.emulateMedia({ reducedMotion: "reduce" });
			const roots = [
				"header",
				".hint",
				".layer-screen",
				".ctl",
				"#words-ex-overlay",
			];
			const bad: string[] = [];
			const check = async (where: string) => {
				await page.waitForTimeout(900);
				for (const p of await englishLeaks(page, roots, english, [
					".lines",
					// Название кнопки Google.
					".sheet li b",
				]))
					bad.push(`${where}: ${p}`);
				for (const p of await layoutProblems(page, roots))
					bad.push(`${where}: ${p}`);
				const [card, cue, head] = await Promise.all([
					hint(page)
						.boundingBox({ timeout: 500 })
						.catch(() => null),
					page
						.getByTestId("cue")
						.boundingBox({ timeout: 500 })
						.catch(() => null),
					page
						.locator("header h1")
						.boundingBox({ timeout: 500 })
						.catch(() => null),
				]);
				for (const [name, box] of [
					["субтитры", cue],
					["название шага", head],
				] as const)
					if (
						card &&
						box &&
						card.x < box.x + box.width &&
						box.x < card.x + card.width &&
						card.y < box.y + box.height &&
						box.y < card.y + card.height
					)
						bad.push(`${where}: подсказка поверх: ${name}`);
				await shot(page, `${lang}-${where}`);
			};
			await check("hero");
			await page.getByTestId("welcome-start").click();
			for (let i = 1; i <= 9; i++) {
				if (i !== 7) await expect(hint(page)).toBeVisible();
				await check(`step${i}`);
				if (i === 3) {
					await page.keyboard.press("KeyE");
					await check("hear");
				}
				if (i === 6) {
					await word(page, 3).click();
					await task(page, "ask");
					await check("answer");
				}
				await page.getByTestId("welcome-skip").click();
			}
			await expect(page.getByTestId("welcome-end")).toBeVisible();
			await check("end");
			expect(bad).toEqual([]);
		});
	});
