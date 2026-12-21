import { readFileSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type BrowserContext, expect, test } from "@playwright/test";
import { EXTENSION_ID } from "../../tools/extension-id";
import {
	chooseProvider,
	fakeCustomApi,
	readDb,
	waitStored,
	withExtension,
} from "./helpers";

const BUILD_DIR = resolve(".output/chrome-mv3");
const DICT_META = JSON.parse(
	readFileSync(resolve("public/dictionary.meta.json"), "utf8"),
) as { version: string; lemmas: number; forms: number };

// `chrome` есть в service worker расширения; типов Chrome в тестах нет.
type LocalArea = { get(keys: string[]): Promise<Record<string, unknown>> };
const SETTINGS = ["words-ex:provider", "words-ex:anthropic-key"];

test("боковая панель открывается без ошибок", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		expect(id).toBe(EXTENSION_ID);

		const page = await context.newPage();
		const errors: string[] = [];
		page.on("pageerror", (error) => errors.push(error.message));
		page.on("console", (message) => {
			if (message.type() === "error") errors.push(message.text());
		});

		await page.goto(`chrome-extension://${id}/sidepanel.html`);
		// Своего заголовка нет: имя и логотип — в заголовке боковой панели Chrome (27g).
		await expect(page.getByRole("tab", { name: "Episode" })).toBeVisible();
		expect(errors).toEqual([]);
	});
});

test("ID не зависит от папки, из которой загружено расширение", async () => {
	const dir = await mkdtemp(join(tmpdir(), "words-ex-"));
	try {
		await cp(BUILD_DIR, dir, { recursive: true });
		await withExtension(dir, async (_context, id) => {
			expect(id).toBe(EXTENSION_ID);
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("Настройки: провайдер и ключ сохраняются; ключ на экран не выводится", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await chooseProvider(context, id, "anthropic", "sk-ant-e2e-1234");
		const worker = context.serviceWorkers()[0];
		expect(
			await worker?.evaluate(
				(keys) =>
					(
						globalThis as unknown as {
							chrome: { storage: { local: LocalArea } };
						}
					).chrome.storage.local.get(keys),
				SETTINGS,
			),
		).toEqual({
			"words-ex:provider": "anthropic",
			"words-ex:anthropic-key": "sk-ant-e2e-1234",
		});

		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await panel.getByRole("tab", { name: "Settings" }).click();
		await expect(panel.getByTestId("provider-anthropic")).toBeChecked();
		const key = panel.getByTestId("anthropic-key");
		await expect(key).toHaveValue("");
		// Ключ на экран не возвращается: только ✓ — «есть».
		await expect(panel.getByTestId("anthropic-key-state")).toHaveText("✓");

		// Пустое поле не стирает ключ; провайдер меняется сразу.
		await key.focus();
		await key.blur();
		await panel.getByTestId("provider-chrome").check();
		await waitStored(panel, { "words-ex:provider": "chrome" });
		expect(
			await worker?.evaluate(
				(keys) =>
					(
						globalThis as unknown as {
							chrome: { storage: { local: LocalArea } };
						}
					).chrome.storage.local.get(keys),
				SETTINGS,
			),
		).toEqual({
			"words-ex:provider": "chrome",
			"words-ex:anthropic-key": "sk-ant-e2e-1234",
		});
	});
});

test("Настройки: рекомендуемый Gemini — первый облачный, с пометкой; тариф по умолчанию бесплатный; без ключа — Chrome", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await panel.getByRole("tab", { name: "Settings" }).click();
		await expect(panel.getByTestId("provider-chrome")).toBeChecked();
		const radios = panel.locator("input[name=provider]");
		await expect(radios).toHaveCount(4);
		await expect(radios.nth(0)).toHaveAttribute("value", "chrome");
		await expect(radios.nth(1)).toHaveAttribute("value", "gemini");
		await expect(radios.nth(2)).toHaveAttribute("value", "anthropic");
		await expect(radios.nth(3)).toHaveAttribute("value", "custom");
		await expect(panel.getByTestId("recommended")).toHaveCount(1);
		await expect(
			panel.locator("label", { has: panel.getByTestId("provider-gemini") }),
		).toContainText("recommended");

		await panel.getByTestId("provider-gemini").check();
		await expect(panel.getByTestId("gemini-free")).toBeChecked();
		await expect(panel.getByTestId("gemini-warning")).toBeVisible();
		await panel.getByTestId("gemini-key").fill("AIza-e2e-1234");
		await waitStored(panel, { "words-ex:provider": "gemini" });
		const stored = await panel.evaluate(
			(keys) =>
				(
					globalThis as unknown as {
						chrome: { storage: { local: LocalArea } };
					}
				).chrome.storage.local.get(keys),
			["words-ex:provider", "words-ex:gemini-free"],
		);
		// Тариф не трогали — в настройках пусто, а пустое и есть «бесплатный» (`isGeminiFree`).
		expect(stored).toEqual({ "words-ex:provider": "gemini" });
	});
});

test("Настройки: Gemini — модель, ключ и тариф сохраняются; предупреждение о данных — у бесплатного", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await panel.getByRole("tab", { name: "Settings" }).click();
		await panel.getByTestId("provider-gemini").check();
		await expect(panel.getByTestId("gemini-model")).toHaveValue(
			"gemini-3.5-flash-lite",
		);
		// По умолчанию тариф бесплатный (этап 12): снимаем и ставим снова.
		await panel.getByTestId("gemini-free").uncheck();
		await expect(panel.getByTestId("gemini-warning")).toHaveCount(0);
		await panel
			.getByTestId("gemini-model")
			.selectOption("gemini-2.5-flash-lite");
		await expect(panel.getByTestId("gemini-key-state")).toHaveText("✕");
		await panel.getByTestId("gemini-key").fill("AIza-e2e-5678");
		// Ключ уходит при уходе из поля: клик по тумблеру — уже не в поле.
		await panel.getByTestId("gemini-free").check();
		await expect(panel.getByTestId("gemini-key-state")).toHaveText("✓");
		await expect(panel.getByTestId("gemini-warning")).toContainText(
			"Google uses the subtitle text you send",
		);
		await waitStored(panel, {
			"words-ex:provider": "gemini",
			"words-ex:gemini-model": "gemini-2.5-flash-lite",
			"words-ex:gemini-key": "AIza-e2e-5678",
			"words-ex:gemini-free": true,
		});

		await panel.reload();
		await panel.getByRole("tab", { name: "Settings" }).click();
		await expect(panel.getByTestId("provider-gemini")).toBeChecked();
		await expect(panel.getByTestId("gemini-model")).toHaveValue(
			"gemini-2.5-flash-lite",
		);
		await expect(panel.getByTestId("gemini-free")).toBeChecked();
		await expect(panel.getByTestId("gemini-warning")).toBeVisible();
		const key = panel.getByTestId("gemini-key");
		await expect(key).toHaveValue("");
		await expect(panel.getByTestId("gemini-key-state")).toHaveText("✓");

		// У Claude ключа нет — ✕ рядом с полем.
		await panel.getByTestId("provider-anthropic").check();
		await expect(panel.getByTestId("anthropic-key-state")).toHaveText("✕");
	});
});

// Этап 27i-b: Custom API в «Settings».
async function customSettings(context: BrowserContext, id: string) {
	const panel = await context.newPage();
	await panel.goto(`chrome-extension://${id}/sidepanel.html`);
	await panel.getByRole("tab", { name: "Settings" }).click();
	await panel.getByTestId("provider-custom").check();
	return panel;
}

test("Настройки: Custom API — с иконкой компаньона; пресет Groq ставит адрес; адрес, модель и ключ переживают перезагрузку", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await customSettings(context, id);
		await expect(
			panel.locator("label", { has: panel.getByTestId("provider-custom") }),
		).toContainText("Custom API");
		await expect(
			panel
				.locator("label", { has: panel.getByTestId("provider-custom") })
				.locator("svg.buddy"),
		).toHaveCount(1);
		await expect(panel.getByTestId("custom-service")).toHaveValue("");
		await panel
			.getByTestId("custom-service")
			.selectOption("https://api.groq.com/openai/v1");
		await expect(panel.getByTestId("custom-url")).toHaveValue(
			"https://api.groq.com/openai/v1",
		);
		await expect(panel.getByTestId("custom-url-state")).toHaveText("✓");
		await panel.getByTestId("custom-model").fill("llama-4-scout");
		await panel.getByTestId("custom-model").press("Enter");
		await expect(panel.getByTestId("custom-key-state")).toHaveText("✕");
		await panel.getByTestId("custom-key").fill("gsk-e2e-1234");
		await panel.getByTestId("custom-key").press("Enter");
		await expect(panel.getByTestId("custom-key-state")).toHaveText("✓");
		await waitStored(panel, {
			"words-ex:provider": "custom",
			"words-ex:custom-url": "https://api.groq.com/openai/v1",
			"words-ex:custom-model": "llama-4-scout",
			"words-ex:custom-key": "gsk-e2e-1234",
		});

		await panel.reload();
		await panel.getByRole("tab", { name: "Settings" }).click();
		await expect(panel.getByTestId("provider-custom")).toBeChecked();
		await expect(panel.getByTestId("custom-service")).toHaveValue(
			"https://api.groq.com/openai/v1",
		);
		await expect(panel.getByTestId("custom-url")).toHaveValue(
			"https://api.groq.com/openai/v1",
		);
		await expect(panel.getByTestId("custom-model")).toHaveValue(
			"llama-4-scout",
		);
		await expect(panel.getByTestId("custom-key")).toHaveValue("");
		await expect(panel.getByTestId("custom-key-state")).toHaveText("✓");
	});
});

test("Настройки: Custom API — Check connection: модели сервера в списке, первая подставлена", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await fakeCustomApi(context);
		const panel = await customSettings(context, id);
		await panel.getByTestId("custom-url").fill("https://llm.example.test/v1");
		await panel.getByTestId("custom-url").press("Enter");
		await panel.getByTestId("custom-key").fill("sk-e2e");
		await panel.getByTestId("custom-key").press("Enter");
		await panel.getByTestId("custom-check").click();
		await expect(panel.getByTestId("custom-check-result")).toHaveText(
			"Connected · 1 models",
		);
		await expect(panel.getByTestId("custom-model")).toHaveValue("test-model");
		await expect(panel.locator("#custom-models option")).toHaveCount(1);
		await waitStored(panel, { "words-ex:custom-model": "test-model" });
	});
});

test("Настройки: Custom API — Check connection с отвергнутым ключом (401) — «The key didn't work»", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await fakeCustomApi(context, { status: 401 });
		const panel = await customSettings(context, id);
		await panel.getByTestId("custom-url").fill("https://llm.example.test/v1");
		await panel.getByTestId("custom-url").press("Enter");
		await panel.getByTestId("custom-check").click();
		await expect(panel.getByTestId("custom-check-result")).toHaveText(
			"The key didn't work",
		);
	});
});

test("Настройки: Custom API — адрес по http не на этом Mac — ✕, проверить связь нельзя", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await customSettings(context, id);
		await panel.getByTestId("custom-url").fill("http://example.com/v1");
		await panel.getByTestId("custom-url").press("Enter");
		await expect(panel.getByTestId("custom-url-state")).toHaveText("✕");
		await expect(panel.getByTestId("custom-check")).toBeDisabled();
		await panel.getByTestId("custom-url").fill("http://localhost:11434/v1");
		await panel.getByTestId("custom-url").press("Enter");
		await expect(panel.getByTestId("custom-url-state")).toHaveText("✓");
		await expect(panel.getByTestId("custom-check")).toBeEnabled();
	});
});

test("Настройки: «О расширении» — версия и авторство Wiktionary (CC BY-SA, GFDL)", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await context.newPage();
		await panel.goto(`chrome-extension://${id}/sidepanel.html`);
		await panel.getByRole("tab", { name: "Settings" }).click();
		const about = panel.getByTestId("about");
		await expect(about.getByTestId("about-version")).toHaveText(/^\d+\.\d+/);
		const credits = about.getByTestId("about-credits");
		await expect(credits).toContainText("Wiktionary");
		await expect(credits).toContainText("kaikki.org");
		// Я6b: словари языков — из того же Wiktionary; с Я9b — 30, японский среди них.
		await expect(credits).toContainText("English and 30 more languages");
		await expect(credits).toContainText("German");
		await expect(credits).toContainText("Japanese");
		await expect(
			credits.getByRole("link", { name: "CC BY-SA 4.0" }),
		).toHaveAttribute(
			"href",
			"https://creativecommons.org/licenses/by-sa/4.0/",
		);
		await expect(credits.getByRole("link", { name: "GFDL" })).toBeVisible();
		// 30b: флаги языков — из flag-icons (MIT).
		await expect(
			credits.getByRole("link", { name: "flag-icons" }),
		).toHaveAttribute("href", "https://github.com/lipis/flag-icons");
		await expect(credits).toContainText("flag-icons (MIT)");
	});
});

test("словарь загружается в IndexedDB один раз: повторный запуск браузера его не перезаливает", async () => {
	// Настоящий словарь — мегабайты: два запуска браузера и загрузка не влезают в 30 с по умолчанию.
	test.setTimeout(90_000);
	const profile = await mkdtemp(join(tmpdir(), "words-ex-profile-"));
	type Loaded = { version: string; loadedAt: number; rows: number };
	const loaded = (context: BrowserContext) =>
		readDb(context, "meta", "dictionary") as Promise<Loaded | null>;
	let first: Loaded | null = null;
	let loadMs = 0;
	try {
		await withExtension(
			BUILD_DIR,
			async (context) => {
				const started = Date.now();
				await expect
					.poll(() => loaded(context), { timeout: 30_000 })
					.toMatchObject({
						version: DICT_META.version,
						rows: DICT_META.lemmas + DICT_META.forms,
					});
				loadMs = Date.now() - started;
				first = await loaded(context);
				expect(await readDb(context, "forms", "ran")).toMatchObject({
					lemmas: expect.arrayContaining(["run"]),
				});
			},
			profile,
		);
		await withExtension(
			BUILD_DIR,
			async (context) => {
				// Ждём столько, сколько заняла первая загрузка, и ещё секунду: перезаливка успела бы
				// записать новую версию.
				await context
					.serviceWorkers()[0]
					?.evaluate(
						(ms) => new Promise((done) => setTimeout(done, ms)),
						loadMs + 1000,
					);
				expect(await loaded(context)).toEqual(first);
			},
			profile,
		);
	} finally {
		await rm(profile, { recursive: true, force: true });
	}
});
