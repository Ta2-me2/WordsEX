import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	type BrowserContext,
	chromium,
	expect,
	type Page,
	type Route,
} from "@playwright/test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { readKnownPack } from "../../src/adapters/words/wordspack-reader";
import { knownTerms } from "../../src/core/known";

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
// `profile` — папка профиля, чтобы перезапустить браузер с теми же хранилищами; по умолчанию — временная.
/** «Поделиться вкладкой» без окна выбора; со звуком: браузер не глушится (27j). */
export const TAB_SHARE = "--auto-accept-this-tab-capture";

export async function withExtension(
	dir: string,
	run: (context: BrowserContext, id: string) => Promise<void>,
	profile = "",
	args: string[] = [],
) {
	const context = await chromium.launchPersistentContext(profile, {
		channel: "chromium",
		// Запись звука страницы (27j): Playwright глушит браузер, и захват вкладки пишет тишину.
		...(args.includes(TAB_SHARE) && { ignoreDefaultArgs: ["--mute-audio"] }),
		args: [
			`--disable-extensions-except=${dir}`,
			`--load-extension=${dir}`,
			...args,
		],
	});
	// Списки «Words» и «Missed by ear» в панели по умолчанию свёрнуты (27g); тестам они нужны
	// раскрытыми. `?folded` — увидеть панель как в первый раз.
	await context.addInitScript(() => {
		if (location.protocol !== "chrome-extension:") return;
		if (new URLSearchParams(location.search).has("folded")) return;
		for (const id of ["words", "peeks"])
			if (localStorage.getItem(`words-ex:open-${id}`) === null)
				localStorage.setItem(`words-ex:open-${id}`, "1");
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

/** Шаг цикла кнопки Words EX: `off`, `always`, `hear` (этап 3c). */
export const powerMode = (page: Page) =>
	page.locator("#words-ex-button").getAttribute("data-mode");

/**
 * Кнопка Words EX в плеере (этап 3c): жмём, пока цикл выкл → «всегда» → «на слух» не придёт
 * к нужному шагу. По умолчанию — «на слух», как раньше включалось из меню.
 */
export async function setPower(
	page: Page,
	on: boolean,
	mode: "hear" | "always" = "hear",
) {
	const want = on ? mode : "off";
	const button = page.locator("#words-ex-button");
	for (let i = 0; i < 3 && (await powerMode(page)) !== want; i++)
		await button.click();
	await expect(button).toHaveAttribute("data-mode", want);
}

/** Статус переводчика — в подсказке кнопки Words EX (этап 3c). */
export const translatorStatus = (page: Page) =>
	page.locator("#words-ex-button").getAttribute("data-status");

/** Общее вкл/выкл в хранилище расширения: «включено с прошлого раза» без жеста на странице. */
export async function storePower(
	context: BrowserContext,
	power: { on: boolean; mode: "hear" | "always" },
) {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	await worker.evaluate((value) => {
		const { chrome } = globalThis as unknown as {
			chrome: { storage: { local: { set(v: object): Promise<void> } } };
		};
		return chrome.storage.local.set({ "words-ex:power": value });
	}, power);
}

/** Настройки в хранилище расширения до открытия страницы: изучаемые языки и т. п. */
export async function storeSettings(
	context: BrowserContext,
	values: Record<string, unknown>,
) {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	await worker.evaluate((v) => {
		const { chrome } = globalThis as unknown as {
			chrome: { storage: { local: { set(v: object): Promise<void> } } };
		};
		return chrome.storage.local.set(v);
	}, values);
}

/**
 * Настройки применяются сразу (27g): ждём, пока значения дойдут до `chrome.storage.local`.
 * Значение `true` у ключа — «есть непустое».
 */
export async function waitStored(
	page: Page,
	expected: Record<string, unknown>,
) {
	await expect
		.poll(async () =>
			page.evaluate(async (keys) => {
				const { chrome } = globalThis as unknown as {
					chrome: {
						storage: {
							local: { get(k: string[]): Promise<Record<string, unknown>> };
						};
					};
				};
				return chrome.storage.local.get(keys);
			}, Object.keys(expected)),
		)
		.toEqual(expected);
}

/** Способ показа перевода в «Настройках» боковой панели (этап 3c). */
export async function chooseDisplay(
	context: BrowserContext,
	id: string,
	display: "open" | "blur" | "hidden",
) {
	const panel = await context.newPage();
	await panel.goto(`chrome-extension://${id}/sidepanel.html`);
	await panel.getByRole("tab", { name: "Settings" }).click();
	await panel.getByTestId(`display-${display}`).check();
	await waitStored(panel, { "words-ex:display": display });
	await panel.close();
}

export const isOn = (page: Page) =>
	page.locator("#words-ex-button").getAttribute("aria-pressed");

/** Запись из IndexedDB расширения (этап 5): читаем в service worker, где живёт БД. */
export async function readDb(
	context: BrowserContext,
	table: "videos" | "tracks" | "translations" | "meta" | "forms" | "practice",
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
 * переводом (этап 8) по умолчанию снимаем: тестам облачных он не нужен; `ask` — оставить.
 * У Gemini — модель и тариф (`free`). У Custom API (27i-b) — адрес (`url`, по умолчанию поддельный
 * сервер) и модель (`model`, по умолчанию `test-model`; пустая — не заполнять).
 */
export async function chooseProvider(
	context: BrowserContext,
	id: string,
	provider: "chrome" | "anthropic" | "gemini" | "custom",
	key?: string,
	{
		ask = false,
		free,
		model,
		url,
	}: { ask?: boolean; free?: boolean; model?: string; url?: string } = {},
) {
	const panel = await context.newPage();
	await panel.goto(`chrome-extension://${id}/sidepanel.html`);
	await panel.getByRole("tab", { name: "Settings" }).click();
	await panel.getByTestId(`provider-${provider}`).check();
	const custom = provider === "custom";
	const customUrl = url ?? "https://llm.example.test/v1";
	const customModel = model ?? "test-model";
	if (custom) {
		await panel.getByTestId("custom-url").fill(customUrl);
		await panel.getByTestId("custom-url").press("Enter");
		if (customModel) {
			await panel.getByTestId("custom-model").fill(customModel);
			await panel.getByTestId("custom-model").press("Enter");
		}
	}
	if (key) {
		await panel.getByTestId(`${provider}-key`).fill(key);
		await panel.getByTestId(`${provider}-key`).press("Enter");
	}
	if (model && !custom)
		await panel.getByTestId("gemini-model").selectOption(model);
	// Тесты Gemini писались под платный тариф: он у них, пока тест не попросит бесплатный.
	const tier = free ?? (provider === "gemini" ? false : undefined);
	if (tier !== undefined)
		await panel.getByTestId("gemini-free").setChecked(tier);
	await panel.getByTestId("paid-confirm").setChecked(ask);
	// Значения по умолчанию (спрашивать, бесплатный тариф, модель 3.5) галочка не меняет —
	// в хранилище их нет: ждём только то, что изменилось.
	await waitStored(panel, {
		"words-ex:provider": provider,
		...(!ask && { "words-ex:paid-confirm": false }),
		...(key && { [`words-ex:${provider}-key`]: key }),
		...(custom && { "words-ex:custom-url": customUrl }),
		...(custom && customModel && { "words-ex:custom-model": customModel }),
		...(!custom &&
			model &&
			model !== "gemini-3.5-flash-lite" && { "words-ex:gemini-model": model }),
		...(tier === false && { "words-ex:gemini-free": false }),
	});
	await panel.close();
}

const CORS = {
	"access-control-allow-origin": "*",
	"access-control-allow-headers": "*",
	"access-control-allow-methods": "POST, OPTIONS",
};

/** Как ведёт себя поддельный API. Объект читается на каждый запрос: тест может менять его на ходу. */
export interface FakeCloudOptions {
	/** Сколько первых ответов на пачки испортить. */
	garbage?: number;
	/** Ответить на всё ошибкой HTTP. */
	status?: number;
	/** Сколько первых запросов пачек получат 429 с паузой 0; `Infinity` — всегда. */
	rateLimit?: number;
	/** После скольких пачек пропадает сеть (запросы пачек обрываются); подготовка проходит. */
	offlineAfter?: number;
	/** Модель отказывается отвечать на пачки. */
	refuse?: boolean;
	/** Модель отказывается отвечать на пачки с этими id фраз (этап 12: отказ на одной фразе). */
	refuseIds?: string[];
	/** Автосубтитры: фразы модели не ложатся на слова пачки. */
	misalign?: boolean;
	/** Автосубтитры: сколько слов в фразе модели; нет — 10. */
	asrWords?: number;
	/** Запрос на деление переводов (этап 36): сколько в нём предложений. */
	onDivide?: (sentences: number) => void;
	/** id фраз каждой пачки, дошедшей до API. */
	onBatch?: (ids: string[]) => void;
	/** Слой 2 попапа (этап 15): задержка ответа на значение в сцене и объяснение, мс. */
	sceneDelayMs?: number;
	/** Идиомы пачки по тексту реплики (этап 16); нет — идиома из первых двух слов, как раньше. */
	idioms?: (line: string) => { expr: string; meaning: string }[];
	/** Custom API (27i): сервер не знает `response_format` — 400, расширение пишет схему в текст. */
	rejectSchema?: boolean;
}

/** Протокол облачного API: что достать из запроса и как ответить. */
interface Wire {
	url: string;
	/** Подпись перевода: `claude: <фраза>`. */
	prefix: string;
	/** Системный промпт и текст запроса. */
	read(body: unknown): { system: string; text: string };
	/** Ответ модели: текст или отказ. */
	reply(text: string, refusal: boolean): unknown;
	/** Тело ошибки HTTP; у 429 — пауза 0. */
	error(status: number): { headers: Record<string, string>; body: unknown };
	/** Ответ потоком (объяснение, этап 15): события SSE по кускам текста. */
	stream(pieces: string[]): string;
	/** Как живой Claude: иногда id с «#» из разметки. */
	hashIds?: boolean;
}

const CLAUDE_WIRE: Wire = {
	url: "https://api.anthropic.com/**",
	prefix: "claude",
	hashIds: true,
	read(body) {
		const b = body as {
			system: string;
			messages: { content: { text: string }[] }[];
		};
		return {
			system: b.system,
			text: b.messages[0]?.content.map((c) => c.text).join("\n") ?? "",
		};
	},
	reply: (text, refusal) => ({
		id: "msg_e2e",
		type: "message",
		role: "assistant",
		model: "claude-haiku-5-5",
		content: [{ type: "text", text }],
		stop_reason: refusal ? "refusal" : "end_turn",
		stop_sequence: null,
		usage: { input_tokens: 100, output_tokens: 50 },
	}),
	stream: (pieces) =>
		sse([
			[
				"message_start",
				{
					type: "message_start",
					message: {
						id: "msg_e2e",
						type: "message",
						role: "assistant",
						model: "claude-haiku-5-5",
						content: [],
						stop_reason: null,
						stop_sequence: null,
						usage: { input_tokens: 100, output_tokens: 1 },
					},
				},
			],
			[
				"content_block_start",
				{
					type: "content_block_start",
					index: 0,
					content_block: { type: "text", text: "" },
				},
			],
			...pieces.map((text): [string, unknown] => [
				"content_block_delta",
				{
					type: "content_block_delta",
					index: 0,
					delta: { type: "text_delta", text },
				},
			]),
			["content_block_stop", { type: "content_block_stop", index: 0 }],
			[
				"message_delta",
				{
					type: "message_delta",
					delta: { stop_reason: "end_turn", stop_sequence: null },
					usage: { output_tokens: 50 },
				},
			],
			["message_stop", { type: "message_stop" }],
		]),
	error: (status): { headers: Record<string, string>; body: unknown } =>
		status === 429
			? {
					headers: {
						"retry-after": "0",
						"access-control-expose-headers": "retry-after",
					},
					body: {
						type: "error",
						error: { type: "rate_limit_error", message: "rate limited" },
					},
				}
			: {
					headers: {},
					body: {
						type: "error",
						error: {
							type: "authentication_error",
							message: "invalid x-api-key",
						},
					},
				},
};

const sse = (events: [string | null, unknown][]) =>
	events
		.map(
			([event, data]) =>
				`${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(data)}\n\n`,
		)
		.join("");

const GEMINI_WIRE: Wire = {
	url: "https://generativelanguage.googleapis.com/**",
	prefix: "gemini",
	read(body) {
		const b = body as {
			systemInstruction?: { parts?: { text: string }[] };
			contents: { parts: { text: string }[] }[];
		};
		return {
			system: b.systemInstruction?.parts?.map((p) => p.text).join("") ?? "",
			text: b.contents[0]?.parts.map((p) => p.text).join("\n") ?? "",
		};
	},
	reply: (text, refusal) => ({
		candidates: [
			{
				content: { role: "model", parts: refusal ? [] : [{ text }] },
				finishReason: refusal ? "PROHIBITED_CONTENT" : "STOP",
			},
		],
		usageMetadata: {
			promptTokenCount: 100,
			candidatesTokenCount: 40,
			thoughtsTokenCount: 10,
		},
	}),
	stream: (pieces) =>
		sse(
			pieces.map((text, i) => [
				null,
				{
					candidates: [
						{
							content: { role: "model", parts: [{ text }] },
							...(i === pieces.length - 1 && { finishReason: "STOP" }),
						},
					],
					...(i === pieces.length - 1 && {
						usageMetadata: {
							promptTokenCount: 100,
							candidatesTokenCount: 40,
							thoughtsTokenCount: 10,
						},
					}),
				},
			]),
		),
	error: (status) => ({
		headers: {},
		body: {
			error: {
				code: status,
				message: status === 429 ? "quota exceeded" : "API key not valid",
				status: status === 429 ? "RESOURCE_EXHAUSTED" : "INVALID_ARGUMENT",
				details:
					status === 429
						? [
								{
									"@type": "type.googleapis.com/google.rpc.RetryInfo",
									retryDelay: "0s",
								},
							]
						: [],
			},
		},
	}),
};

/** Custom API (27i): сервер с протоколом OpenAI Chat Completions. */
const OPENAI_WIRE: Wire = {
	url: "https://llm.example.test/**",
	prefix: "custom",
	read(body) {
		const b = body as { messages: { content: string }[] };
		return {
			system: b.messages[0]?.content ?? "",
			text: b.messages[1]?.content ?? "",
		};
	},
	reply: (text, refusal) => ({
		choices: [
			{
				message: { role: "assistant", content: refusal ? "" : text },
				finish_reason: refusal ? "content_filter" : "stop",
			},
		],
		usage: { prompt_tokens: 100, completion_tokens: 50 },
	}),
	stream: (pieces) =>
		sse([
			...pieces.map((text): [null, unknown] => [
				null,
				{ choices: [{ delta: { content: text } }] },
			]),
			[
				null,
				{
					choices: [{ delta: {}, finish_reason: "stop" }],
					usage: { prompt_tokens: 100, completion_tokens: 50 },
				},
			],
		]).concat("data: [DONE]\n\n"),
	error: (status): { headers: Record<string, string>; body: unknown } => ({
		headers: status === 429 ? { "retry-after": "0" } : {},
		body: {
			error: { message: status === 429 ? "rate limited" : "invalid key" },
		},
	}),
};

/**
 * Поддельный облачный API: запросы фона перехватываются в контексте. Подготовка — глоссарий,
 * пачка — `<провайдер>: <фраза>` с идиомой из первых двух слов. Сбои — по `FakeCloudOptions`.
 */
async function fakeCloudApi(
	context: BrowserContext,
	wire: Wire,
	options: FakeCloudOptions,
) {
	let limited = 0;
	let answered = 0;
	const seen = { prepare: 0, batch: 0, lookup: 0, explain: 0, chat: 0 } as {
		prepare: number;
		batch: number;
		lookup: number;
		explain: number;
		chat: number;
		/** Системные промпты всех запросов: язык значений (27h) видно по ним. */
		readonly systems: string[];
		/** Тексты всех запросов: отчёт проверки игры (Д6) виден по ним. */
		readonly texts: string[];
	};
	// Неперечисляемое: прежние тесты сравнивают счётчики через `toEqual`.
	Object.defineProperty(seen, "systems", { value: [], enumerable: false });
	Object.defineProperty(seen, "texts", { value: [], enumerable: false });
	const fail = (status: number) => {
		const { headers, body } = wire.error(status);
		return {
			status,
			headers: { ...CORS, ...headers },
			contentType: "application/json",
			body: JSON.stringify(body),
		};
	};
	const ok = (text: string, refusal = false) => ({
		headers: CORS,
		contentType: "application/json",
		body: JSON.stringify(wire.reply(text, refusal)),
	});
	await context.route(wire.url, async (route) => {
		const request = route.request();
		if (request.method() === "OPTIONS")
			return route.fulfill({ status: 204, headers: CORS });
		// «Check connection» (27i-b): список моделей сервера.
		if (request.method() === "GET" && request.url().endsWith("/models")) {
			if (options.status) return route.fulfill(fail(options.status));
			return route.fulfill({
				headers: CORS,
				contentType: "application/json",
				body: JSON.stringify({ data: [{ id: "test-model" }] }),
			});
		}
		const json = request.postDataJSON() as Record<string, unknown>;
		if (options.rejectSchema && "response_format" in json)
			return route.fulfill({
				status: 400,
				headers: CORS,
				contentType: "application/json",
				body: JSON.stringify({
					error: { message: "response_format is not supported" },
				}),
			});
		const { system, text: all } = wire.read(json);
		seen.systems.push(system);
		seen.texts.push(all);
		// Слой 2 попапа (этап 15): форма `base-<слово>`, значение `в сцене: <слово>`, объяснение — `(<слово клика>)`
		// и реплика, потоком в три куска.
		const lookup = system.includes('Return "lemma"');
		// Мини-чат (27d): разговор после «Conversation:», ответ — «Ответ: <последний вопрос>» потоком.
		if (all.includes("Conversation:\n")) {
			seen.chat++;
			const question = all.split("Learner: ").at(-1) ?? "";
			return route
				.fulfill({
					headers: CORS,
					contentType: "text/event-stream",
					body: wire.stream(["Ответ: ", question]),
				})
				.catch(() => {});
		}
		// Объяснение — реплика под «Line:» без слова; у пачек — «Translate:».
		if (lookup || all.includes("Line:\n")) {
			seen[lookup ? "lookup" : "explain"]++;
			if (options.sceneDelayMs)
				await new Promise((r) => setTimeout(r, options.sceneDelayMs));
			if (options.status)
				return route.fulfill(fail(options.status)).catch(() => {});
			const line = all.split("Line:\n")[1]?.split("\n\n")[0] ?? "";
			const answer = lookup
				? route.fulfill(
						ok(
							JSON.stringify({
								lemma: `base-${all.split("Word: ")[1] ?? ""}`,
								meaning: `в сцене: ${all.split("Word: ")[1] ?? ""}`,
							}),
						),
					)
				: route.fulfill({
						headers: CORS,
						contentType: "text/event-stream",
						// Реплика — жирным, как модель выделяет английское: попап рисует <b>.
						body: wire.stream([
							`Объяснение (${all.split("Clicked word: ")[1] ?? ""}): **`,
							line.slice(0, 4),
							`${line.slice(4)}**`,
						]),
					});
			// Попап отменил запрос, пока подделка ждала: отвечать некому.
			return answer.catch(() => {});
		}
		// Деление переводов (этап 36): у части `i` предложения `k` перевод «claude k.i».
		if (system.includes("cut into numbered parts")) {
			const sentences = all.split(/^Sentence \d+$/m).slice(1);
			options.onDivide?.(sentences.length);
			return route.fulfill(
				ok(
					JSON.stringify({
						sentences: sentences.map((sentence, k) => ({
							parts: [...sentence.matchAll(/^\d+\. /gm)].map(
								(_, i) => `${wire.prefix} ${k + 1}.${i + 1}`,
							),
						})),
					}),
				),
			);
		}
		const prepare = system.startsWith("You prepare");
		seen[prepare ? "prepare" : "batch"]++;
		// Фразы для перевода — после «Translate:», до контекста после.
		const part =
			all.split("Translate:\n")[1]?.split("\n\nContext after")[0] ?? "";
		const blocks = part.split(/^#/m).filter(Boolean);
		if (!prepare) {
			if (limited < (options.rateLimit ?? 0)) {
				limited++;
				return route.fulfill(fail(429));
			}
			if (
				options.offlineAfter !== undefined &&
				answered >= options.offlineAfter
			)
				return route.abort("internetdisconnected");
			answered++;
			const ids = blocks.map((b) => b.split("\n")[0] ?? "");
			options.onBatch?.(ids);
			if (options.refuse || ids.some((id) => options.refuseIds?.includes(id)))
				return route.fulfill(ok("", true));
		}
		if (options.status) return route.fulfill(fail(options.status));
		let text: string;
		if (prepare)
			text = JSON.stringify({
				glossary: [{ en: "Joey", ru: "Джоуи" }],
				characters: [{ name: "Joey", gender: "m" }],
				synopsis: "Тестовое видео.",
			});
		else if (seen.batch <= (options.garbage ?? 0)) text = "не JSON";
		else if (system.includes("automatic captions")) {
			// Автосубтитры (этап 11b): поток слов режется на фразы по 10 слов, с заглавной и точкой.
			const words = part.trim().split(" ");
			const size = options.asrWords ?? 10;
			const phrases = [];
			for (let i = 0; i < words.length; i += size) {
				const said = words.slice(i, i + size).join(" ");
				const en = `${said.charAt(0).toUpperCase()}${said.slice(1)}.`;
				phrases.push({
					text: en,
					ru: `${wire.prefix}: ${en}`,
					idioms: options.idioms?.(en) ?? [],
				});
			}
			text = JSON.stringify({
				phrases: options.misalign
					? [{ text: "Something else entirely.", ru: "Что-то", idioms: [] }]
					: phrases,
			});
		} else {
			const items = blocks.map((block) => {
				const [id = "", ...lines] = block.trimEnd().split("\n");
				const line = lines.join("\n");
				return {
					id: wire.hashIds && Number(id) % 2 ? `#${id}` : id,
					ru: `${wire.prefix}: ${line}`,
					// Идиома — первые два слова реплики: номера слов найдёт расширение.
					idioms: options.idioms
						? options.idioms(line)
						: [
								{
									expr: line.split(" ").slice(0, 2).join(" "),
									meaning: "идиома",
								},
							],
				};
			});
			text = JSON.stringify({ items });
		}
		return route.fulfill(ok(text));
	});
	return seen;
}

/** Поддельный API Anthropic (этап 7b). */
export const fakeClaudeApi = (
	context: BrowserContext,
	options: FakeCloudOptions = {},
) => fakeCloudApi(context, CLAUDE_WIRE, options);

/** Поддельный API Gemini (этап 10b): тот же разбор и те же сбои, свой формат. */
export const fakeGeminiApi = (
	context: BrowserContext,
	options: FakeCloudOptions = {},
) => fakeCloudApi(context, GEMINI_WIRE, options);

/** Поддельный Custom API (27i): сервер с протоколом OpenAI, тот же разбор и те же сбои. */
export const fakeCustomApi = (
	context: BrowserContext,
	options: FakeCloudOptions = {},
) => fakeCloudApi(context, OPENAI_WIRE, options);

/** Все строки таблицы: читаем в service worker, где живёт БД. Таблицы ещё нет — `[]`. */
export async function readAll(
	context: BrowserContext,
	table: string,
): Promise<Record<string, unknown>[]> {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	return worker.evaluate(
		(store) =>
			new Promise<Record<string, unknown>[]>((done, fail) => {
				const open = indexedDB.open("words-ex");
				open.onerror = () => fail(open.error);
				open.onsuccess = () => {
					const db = open.result;
					if (!db.objectStoreNames.contains(store)) {
						db.close();
						return done([]);
					}
					const all = db.transaction(store).objectStore(store).getAll();
					all.onerror = () => fail(all.error);
					all.onsuccess = () => {
						db.close();
						done(all.result as Record<string, unknown>[]);
					};
				};
			}),
		table,
	);
}

/** Строки таблицы `words` (этап 17). */
export const readWords = (context: BrowserContext) => readAll(context, "words");

/** Строки таблицы `peeks` (этап 18). */
export const readPeeks = (context: BrowserContext) => readAll(context, "peeks");

/** Счётчики дневника по тексту реплики. */
export const peekCounts = async (context: BrowserContext) =>
	Object.fromEntries(
		(await readPeeks(context)).map((row) => [row.text, row.count]),
	);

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
				// Своей дорожки может и не быть (Я2a): тогда видео узнаётся по языку видео.
				const found = Object.entries(all).find(([, status]) => {
					const s = status as {
						subtitles?: { videoKey?: string };
						lang?: { videoKey?: string };
					};
					return s.subtitles?.videoKey === key || s.lang?.videoKey === key;
				});
				return found?.[0].split(":").at(-1) ?? "";
			}, videoKey);
			return tabId;
		})
		.not.toBe("");
	const panel = await context.newPage();
	await panel.goto(`chrome-extension://${id}/sidepanel.html?tab=${tabId}`);
	return panel;
}

/** Файл, который панель отдала `chrome.downloads`. */
export interface SavedPack {
	name: string;
	manifest: {
		decks: { id: string; name: string; parentID?: string }[];
		entries: Record<string, unknown>[];
	};
	files: Record<string, Uint8Array>;
}

/**
 * Перехват `chrome.downloads.download` в панели (этап 20): копия файла уходит в `window.__packs`,
 * потом вызывается настоящая загрузка. С `fail` загрузка отклоняется этой ошибкой. Звать после
 * открытия панели и до клика: панель берёт метод в момент нажатия.
 */
export async function spyDownloads(panel: Page, fail?: string) {
	await panel.evaluate((failure) => {
		const g = globalThis as unknown as {
			browser?: { runtime?: { id?: string } };
			chrome: unknown;
			__packs?: { name: string; bytes: number[] }[];
		};
		const api = (g.browser?.runtime?.id ? g.browser : g.chrome) as {
			downloads: {
				download(o: { url: string; filename: string }): Promise<number>;
			};
		};
		g.__packs = [];
		const real = api.downloads.download.bind(api.downloads);
		api.downloads.download = async (options) => {
			if (failure) throw new Error(failure);
			const buffer = await (await fetch(options.url)).arrayBuffer();
			g.__packs?.push({
				name: options.filename,
				bytes: [...new Uint8Array(buffer)],
			});
			return real(options);
		};
	}, fail);
}

/** Файлы, пойманные `spyDownloads`: имя, `words.json` и всё содержимое zip. */
export async function readPacks(panel: Page): Promise<SavedPack[]> {
	const raw = await panel.evaluate(
		() =>
			(
				globalThis as unknown as {
					__packs?: { name: string; bytes: number[] }[];
				}
			).__packs ?? [],
	);
	return raw.map(({ name, bytes }) => {
		const files = unzipSync(new Uint8Array(bytes));
		const json = files["words.json"];
		if (!json) throw new Error(`в ${name} нет words.json`);
		return { name, manifest: JSON.parse(strFromU8(json)), files };
	});
}

/** Текстовые файлы, пойманные `spyDownloads` (этап 25): имя и содержимое без BOM. */
export async function readDownloads(
	panel: Page,
): Promise<{ name: string; text: string }[]> {
	const raw = await panel.evaluate(
		() =>
			(
				globalThis as unknown as {
					__packs?: { name: string; bytes: number[] }[];
				}
			).__packs ?? [],
	);
	return raw.map(({ name, bytes }) => ({
		name,
		text: new TextDecoder().decode(new Uint8Array(bytes)),
	}));
}

// Сбор аудио (этап 23): тон вместо звука вкладки — `tabCapture` без вызова расширения в
// автотесте недоступен.
export const AUTOPLAY = ["--autoplay-policy=no-user-gesture-required"];

/** Клип в таблице `audio`. */
export interface AudioRecord {
	id: string;
	bytes: Uint8Array;
	ext: string;
	seconds?: number;
}

/** Источник звука «тон» для следующих сборов (только в сборке E2E). */
export async function useTone(context: BrowserContext) {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	await worker.evaluate(async () => {
		const { chrome } = globalThis as unknown as {
			chrome: {
				storage: {
					session: { set(items: Record<string, unknown>): Promise<void> };
				};
			};
		};
		await chrome.storage.session.set({ "words-ex:audio-source": "tone" });
	});
}

/** Строки таблицы `audio` (этап 23). */
export const readAudio = async (context: BrowserContext) =>
	(await readAll(context, "audio")) as unknown as AudioRecord[];

/** Строки таблицы `known` (этап 24). */
/** Известные из Words (Я7b: таблица `knownWords`, строки с языком профиля). */
export const readKnown = (context: BrowserContext) =>
	readAll(context, "knownWords");

/**
 * `.wordspack` для импорта (этап 24): профили en→ru и de→ru, колоды «Friends» и
 * «S02E05 · на слух», лишний файл в Media/.
 */
export function wordsPack(
	entries: {
		term: string;
		deck?: "main" | "hear";
		profile?: "en" | "de";
		kind?: string;
	}[],
): Buffer {
	const json = {
		format: 1,
		profiles: [
			{ id: "P-EN", learningCode: "en", nativeCode: "ru" },
			{ id: "P-DE", learningCode: "de", nativeCode: "ru" },
		],
		decks: [
			{ id: "D-MAIN", name: "Friends", profileID: "P-EN" },
			{ id: "D-HEAR", name: "S02E05 · на слух", profileID: "P-EN" },
		],
		entries: entries.map((e) => ({
			profileID: e.profile === "de" ? "P-DE" : "P-EN",
			deckID: e.deck === "hear" ? "D-HEAR" : "D-MAIN",
			term: e.term,
			...(e.kind && { kind: e.kind }),
		})),
	};
	return Buffer.from(
		zipSync({
			"words.json": strToU8(JSON.stringify(json)),
			"Media/x.m4a": new Uint8Array([1, 2, 3]),
		}),
	);
}

/** Выбирает файл в блоке «Слова из Words» панели и ждёт итог (готово или ошибка). */
export async function importKnownPack(
	panel: Page,
	buffer: Buffer,
	name = "English.wordspack",
) {
	// Импорта файлом в интерфейсе нет (27g): тот же разбор, что был у кнопки, и то же сообщение фону.
	const terms = knownTerms(readKnownPack(new Uint8Array(buffer)));
	// Первая загрузка словаря в IndexedDB — секунды: фон ждёт её перед импортом.
	await panel.evaluate(
		async ({ terms, name }) => {
			const { chrome } = globalThis as unknown as {
				chrome: { runtime: { sendMessage(m: unknown): Promise<unknown> } };
			};
			const res = (await chrome.runtime.sendMessage({
				channel: "words-ex:db",
				op: "importKnown",
				terms,
				file: name,
			})) as { ok: boolean; error?: string };
			if (!res.ok) throw new Error(res.error);
		},
		{ terms, name },
	);
}

/** Папки поддельного посредника для E2E моста (этап М1a). */
export interface BridgePaths {
	dataDir: string;
	/** Строки `log.jsonl` посредника: `start` — запуск процесса, остальное — запросы. */
	log(): { op: string }[];
	/** Поставить посредника в профиль позже (для `install: false`): «мост появился». */
	install(): void;
}

/**
 * Браузер с расширением и поддельным посредником: файл-разрешение лежит в профиле,
 * `snapshot.json` — в папке данных. `install: false` — посредника нет.
 */
export async function withBridge(
	dir: string,
	run: (
		context: BrowserContext,
		id: string,
		bridge: BridgePaths,
	) => Promise<void>,
	options: {
		snapshot?: object;
		install?: boolean;
		args?: string[];
		/** Записей на страницу `snapshot` (М8); нет — одной страницей, как Words 1.x. */
		pageSize?: number;
		/**
		 * Что Words умеет и хранит — до запуска браузера: первая сверка идёт сразу после него, и
		 * записанное позже она может не застать.
		 */
		before?: (dataDir: string) => void;
	} = {},
) {
	const { installFakeBridge } = await import("../../tools/fake-bridge/install");
	const profile = mkdtempSync(join(tmpdir(), "bridge-profile-"));
	const dataDir = mkdtempSync(join(tmpdir(), "bridge-data-"));
	mkdirSync(dataDir, { recursive: true });
	if (options.snapshot)
		writeFileSync(
			join(dataDir, "snapshot.json"),
			JSON.stringify(options.snapshot),
		);
	if (options.pageSize)
		writeFileSync(join(dataDir, "page-size.json"), String(options.pageSize));
	options.before?.(dataDir);
	const install = () =>
		void installFakeBridge({
			manifestDir: join(profile, "NativeMessagingHosts"),
			dataDir,
		});
	if (options.install !== false) install();
	try {
		await withExtension(
			dir,
			(context, id) =>
				run(context, id, {
					dataDir,
					install,
					log: () => {
						try {
							return readFileSync(join(dataDir, "log.jsonl"), "utf8")
								.split("\n")
								.filter(Boolean)
								.map((line) => JSON.parse(line) as { op: string });
						} catch {
							return [];
						}
					},
				}),
			profile,
			options.args ?? [],
		);
	} finally {
		rmSync(profile, { recursive: true, force: true });
		rmSync(dataDir, { recursive: true, force: true });
	}
}

/** id вкладки по шаблону адреса: читаем в service worker, где есть `chrome.tabs` (этап Л1). */
export async function tabIdByUrl(
	context: BrowserContext,
	pattern: string,
): Promise<number> {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	const id = await worker.evaluate(async (url) => {
		const { chrome } = globalThis as unknown as {
			chrome: {
				tabs: { query(q: object): Promise<{ id?: number }[]> };
			};
		};
		return (await chrome.tabs.query({ url }))[0]?.id ?? -1;
	}, pattern);
	if (id < 0) throw new Error(`нет вкладки ${pattern}`);
	return id;
}

/** Значение из `chrome.storage.session` (этап Л1: состояние пробы). */
export async function readSession<T>(
	context: BrowserContext,
	key: string,
): Promise<T | undefined> {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	return worker.evaluate(async (name) => {
		const { chrome } = globalThis as unknown as {
			chrome: {
				storage: {
					session: { get(k: string): Promise<Record<string, unknown>> };
				};
			};
		};
		return (await chrome.storage.session.get(name))[name];
	}, key) as Promise<T | undefined>;
}

// Мост к Words (этапы М3, М4, Л6): снимок поддельного посредника и пакеты в его `Inbox`.

/** Снимок Words для `snapshot.json` посредника: профиль en→ru, колода Friends. */
export const bridgeSnapshot = (terms: string[], changedAt: string) => ({
	changedAt,
	profiles: [{ id: "P", learningCode: "en", nativeCode: "ru" }],
	decks: [{ id: "D", name: "Friends" }],
	entries: terms.map((term) => ({ profileID: "P", deckID: "D", term })),
});

/** Снимок с профилями en→ru и de→ru (Я7b); `german` — термины немецкого профиля. */
export const bridgeSnapshotDe = (
	english: string[],
	german: string[],
	changedAt: string,
) => ({
	changedAt,
	profiles: [
		{ id: "P", learningCode: "en", nativeCode: "ru" },
		{ id: "G", learningCode: "de", nativeCode: "ru" },
	],
	decks: [
		{ id: "D", name: "Friends" },
		{ id: "E", name: "Deutsch mit Anna" },
	],
	entries: [
		...english.map((term) => ({ profileID: "P", deckID: "D", term })),
		...german.map((term) => ({ profileID: "G", deckID: "E", term })),
	],
});

/** Пакеты, дошедшие до посредника, по порядку имён. */
export const inboxFiles = (dataDir: string) => {
	const inbox = join(dataDir, "Inbox");
	return existsSync(inbox)
		? readdirSync(inbox)
				.filter((name) => !name.endsWith(".tmp"))
				.sort()
		: [];
};

/** `words.json` и все файлы пакета из `Inbox`. */
export const packEntries = (dataDir: string, name: string) => {
	const files = unzipSync(
		new Uint8Array(readFileSync(join(dataDir, "Inbox", name))),
	);
	const manifest = JSON.parse(
		new TextDecoder().decode(files["words.json"]),
	) as {
		decks: { id: string; name: string; parentID?: string }[];
		entries: {
			term: string;
			kind?: string;
			exampleAudio?: { file: string };
			audio?: { file: string };
			source?: { label: string; url?: string };
		}[];
	};
	return { manifest, files };
};

/**
 * Строки мимо каталога на псевдоязыке (этап 30a): видимый текст и подписи (`aria-label`, `title`,
 * `placeholder`, `alt`) с латиницей. Строки каталога на псевдоязыке латиницы не содержат
 * (`src/core/pseudo.ts`); `skip` — содержимое, а не интерфейс: субтитры, слова, словарь.
 * Сканирует и открытые shadow root. Бренды — `allowed`.
 */
export async function pseudoLeaks(
	page: Page,
	roots: string[],
	skip: string[] = [],
	allowed: string[] = [],
): Promise<string[]> {
	return page.evaluate(
		({ roots, skip, allowed }) => {
			const BRANDS = [
				"Words EX",
				// Имя провайдера в списке, как Chrome, Claude и Gemini.
				"Custom API",
				"Words",
				"YouTube",
				"Netflix",
				"Chrome",
				"Gemini",
				"Claude",
				"Google",
				"AI Studio",
				"Anthropic",
				"OpenAI",
				"Wiktionary",
				"kaikki.org",
				"CC BY-SA",
				"GFDL",
				"API",
				"SRT",
				"Markdown",
				"VTT",
				"ASS",
				"Haiku",
				"Flash-Lite",
				"Flash",
				...allowed,
			];
			const leaks = new Set<string>();
			const clean = (text: string) => {
				let rest = text;
				for (const brand of BRANDS) rest = rest.split(brand).join(" ");
				return (
					rest
						.replace(/https?:\/\/\S+|chrome:\/\/\S+/g, " ")
						// Адреса сайтов: `meet.google.com` в подписи «Remove …».
						.replace(/\b[\w-]+(\.[\w-]+)+\b/g, " ")
						.replace(/\b[A-Z]{1,3}\d*\b/g, " ")
						.replace(/\b\d+(\.\d+)?\s?(K|MB|KB|ms|px|%)\b/g, " ")
				);
			};
			const check = (text: string | null | undefined, where: string) => {
				if (!text?.trim()) return;
				if (/[A-Za-z]{2,}/.test(clean(text)))
					leaks.add(`${where}: ${text.trim().slice(0, 140)}`);
			};
			const hidden = (el: Element) => {
				const style = getComputedStyle(el);
				return style.display === "none" || style.visibility === "hidden";
			};
			const visit = (node: Node, path: string) => {
				if (node instanceof Element) {
					if (skip.some((s) => node.matches(s))) return;
					if (node.tagName === "STYLE" || node.tagName === "SCRIPT") return;
					if (hidden(node)) return;
					const name =
						node.getAttribute("data-testid") ?? node.id ?? node.tagName;
					const here = `${path}/${name || node.tagName.toLowerCase()}`;
					for (const attr of ["aria-label", "title", "placeholder", "alt"])
						check(node.getAttribute(attr), `${here}[${attr}]`);
					if (node.shadowRoot) visit(node.shadowRoot, `${here}#shadow`);
					for (const child of node.childNodes) visit(child, here);
					return;
				}
				if (node.nodeType === Node.TEXT_NODE) check(node.textContent, path);
				else for (const child of node.childNodes) visit(child, path);
			};
			for (const selector of roots)
				for (const root of document.querySelectorAll(selector))
					visit(root, selector);
			return [...leaks];
		},
		{ roots, skip, allowed },
	);
}

/**
 * Вёрстка на длинных языках и справа налево (этап 30b): текст, вылезший из своего элемента без
 * многоточия; соседи в строке `.row`, наехавшие друг на друга; элементы за краем окна.
 * Сканирует и открытые shadow root.
 */
export async function layoutProblems(
	page: Page,
	roots: string[],
): Promise<string[]> {
	return page.evaluate((roots) => {
		const problems = new Set<string>();
		const name = (el: Element) =>
			el.getAttribute("data-testid") ??
			(el.id || `${el.tagName.toLowerCase()}.${el.className}`);
		const width = document.documentElement.clientWidth;
		const visible = (el: Element) => {
			const style = getComputedStyle(el);
			const box = el.getBoundingClientRect();
			return (
				style.display !== "none" &&
				style.visibility !== "hidden" &&
				box.width > 0 &&
				box.height > 0
			);
		};
		// Спрятано для глаз (только для читалки) или прозрачный слой поверх строки (`input` выбора).
		const hidden = (el: Element) => {
			const style = getComputedStyle(el);
			const box = el.getBoundingClientRect();
			return (
				style.clipPath.startsWith("inset(50%") ||
				box.width <= 1 ||
				style.opacity === "0"
			);
		};
		const visit = (el: Element) => {
			if (!visible(el) || hidden(el)) return;
			const style = getComputedStyle(el);
			const box = el.getBoundingClientRect();
			const clipped =
				style.textOverflow === "ellipsis" ||
				style.overflowX === "auto" ||
				style.overflowX === "scroll";
			if (
				!clipped &&
				el.scrollWidth > el.clientWidth + 1 &&
				el.clientWidth > 0 &&
				style.overflowX !== "visible"
			)
				problems.add(`${name(el)}: текст шире элемента`);
			if (box.left < -1 || box.right > width + 1)
				problems.add(
					`${name(el)}: за краем окна (${Math.round(box.left)}…${Math.round(box.right)} из ${width})`,
				);
			if (el.classList.contains("row")) {
				const kids = [...el.children].filter(
					(kid) =>
						visible(kid) &&
						!hidden(kid) &&
						getComputedStyle(kid).position !== "absolute",
				);
				for (const kid of kids) {
					const k = kid.getBoundingClientRect();
					if (k.left < box.left - 1 || k.right > box.right + 1)
						problems.add(`${name(kid)}: вылез из строки ${name(el)}`);
				}
				for (let i = 1; i < kids.length; i++) {
					const a = kids[i - 1]?.getBoundingClientRect();
					const b = kids[i]?.getBoundingClientRect();
					if (!a || !b) continue;
					const sameLine = a.top < b.bottom - 2 && b.top < a.bottom - 2;
					const overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
					if (sameLine && overlap > 1)
						problems.add(
							`${name(el)}: соседи наехали на ${Math.round(overlap)} px`,
						);
				}
			}
			if (el.shadowRoot)
				for (const child of el.shadowRoot.children) visit(child);
			for (const child of el.children) visit(child);
		};
		for (const selector of roots)
			for (const root of document.querySelectorAll(selector)) visit(root);
		return [...problems];
	}, roots);
}

/**
 * Английские строки каталога на экране при другом языке интерфейса (этап 30c): текст узла или
 * подсказка (`title`, `aria-label`, `placeholder`) целиком совпадает с английским значением,
 * у которого перевод другой. Строки с подстановками сравниваются шаблоном. Сканирует и shadow root.
 */
export async function englishLeaks(
	page: Page,
	roots: string[],
	english: string[],
	skip: string[] = [],
): Promise<string[]> {
	return page.evaluate(
		({ roots, english, skip }) => {
			const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
			const patterns = english.map(
				(text) =>
					new RegExp(`^${quote(text.trim()).replace(/\\\{\w+\\\}/g, ".+?")}$`),
			);
			const isEnglish = (text: string) => {
				const s = text.replace(/\s+/g, " ").trim();
				return s.length > 1 && patterns.some((re) => re.test(s));
			};
			const found = new Set<string>();
			const visit = (node: Node) => {
				if (node instanceof Element) {
					if (skip.some((sel) => node.matches(sel))) return;
					const style = getComputedStyle(node);
					if (style.display === "none" || style.visibility === "hidden") return;
					for (const attr of ["title", "aria-label", "placeholder"]) {
						const value = node.getAttribute(attr);
						if (value && isEnglish(value)) found.add(`${attr}: ${value}`);
					}
					if (node.shadowRoot)
						for (const child of node.shadowRoot.childNodes) visit(child);
				} else if (node.nodeType === Node.TEXT_NODE) {
					const text = node.textContent ?? "";
					if (isEnglish(text)) found.add(text.trim());
				}
				for (const child of node.childNodes) visit(child);
			};
			for (const selector of roots)
				for (const root of document.querySelectorAll(selector)) visit(root);
			return [...found];
		},
		{ roots, english, skip },
	);
}

type Entry = string | Record<string, string>;
const readCatalog = (lang: string) =>
	JSON.parse(
		readFileSync(resolve("public/locales", `${lang}.json`), "utf8"),
	) as Record<string, Entry>;
const forms = (entry: Entry | undefined) =>
	entry === undefined
		? []
		: typeof entry === "string"
			? [entry]
			: Object.values(entry);
// Имена не переводятся: «Words» на экране — приложение, а не «слова».
const NAMES = new Set(["Words", "Words EX", "Auto"]);
/** Английские строки каталога, у которых в `lang` перевод другой, — для `englishLeaks`. */
export function untranslatedEnglish(lang: string): string[] {
	const en = readCatalog("en");
	const catalog = readCatalog(lang);
	const out = new Set<string>();
	for (const [key, value] of Object.entries(en)) {
		const local = new Set(forms(catalog[key]));
		for (const text of forms(value))
			if (!local.has(text) && !NAMES.has(text.trim()) && /[a-z]{2}/i.test(text))
				out.add(text);
	}
	return [...out];
}
