import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { unzipSync } from "fflate";
import { syntheticSnapshot } from "../../tools/fake-bridge/snapshot";
import { chooseProvider, waitStored, withBridge } from "./helpers";

// Мост к Words на поддельном посреднике (этап М1a): настоящий Native Messaging, посредник —
// процесс Node из tools/fake-bridge. Результаты замеров идут в аннотации и в «Итоги спайков».
const BUILD_DIR = resolve(".output/chrome-mv3");

async function openProbe(
	context: import("@playwright/test").BrowserContext,
	id: string,
) {
	const panel = await context.newPage();
	await panel.goto(`chrome-extension://${id}/sidepanel.html`);
	await panel.getByRole("tab", { name: "Settings" }).click();
	return panel;
}

/** Нажать кнопку пробы и дождаться нового ответа; вернуть разобранный JSON. */
async function probe(
	panel: Page,
	button: "hello" | "snapshot" | "push" | "push-20",
	transport: "send" | "connect" = "send",
) {
	const before = await panel.getByTestId("bridge-log").locator("li").count();
	await panel.getByTestId("bridge-transport").selectOption(transport);
	await panel.getByTestId(`bridge-${button}`).click();
	await expect(panel.getByTestId("bridge-log").locator("li")).toHaveCount(
		before + 1,
		{ timeout: 30_000 },
	);
	return JSON.parse(
		(await panel.getByTestId("bridge-out").textContent()) ?? "{}",
	);
}

/**
 * Панель при открытии сама сверяет слова с Words (этап М3): `hello` и `snapshot` в журнале.
 * Ждём этого и считаем запросы пробы от неё.
 */
async function afterAutoSync(bridge: { log(): { op: string }[] }) {
	await expect
		.poll(() => bridge.log().some((l) => l.op === "snapshot"))
		.toBe(true);
	const count = (op: string) => bridge.log().filter((l) => l.op === op).length;
	return { hello: count("hello"), start: count("start"), count };
}

const note = (type: string, description: string) =>
	test.info().annotations.push({ type, description });

test("мост: hello через send и connect", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id, bridge) => {
			const panel = await openProbe(context, id);
			const base = await afterAutoSync(bridge);
			for (const transport of ["send", "connect"] as const) {
				const result = await probe(panel, "hello", transport);
				expect(result.reply.ok).toBe(true);
				expect(result.reply.value.bridge).toBe("fake-1");
				note(`hello ${transport}`, `${result.ms} мс`);
			}
			expect(base.count("hello")).toBe(base.hello + 2);
		},
		{ snapshot: syntheticSnapshot(10) },
	);
});

test("мост: snapshot 5000 слов", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id) => {
			const panel = await openProbe(context, id);
			const result = await probe(panel, "snapshot");
			expect(result.reply.ok).toBe(true);
			expect(result.terms.words).toBeGreaterThan(0);
			expect(result.terms.expressions).toBeGreaterThan(0);
			note("snapshot 5000", `${result.gotBytes} байт, ${result.ms} мс`);
		},
		{ snapshot: syntheticSnapshot(5000) },
	);
});

test("мост: snapshot больше 1 МБ", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id) => {
			const panel = await openProbe(context, id);
			const result = await probe(panel, "snapshot");
			expect(result.reply.ok).toBe(false);
			note("snapshot 15000", `${result.reply.code}: ${result.reply.error}`);
		},
		{ snapshot: syntheticSnapshot(15_000) },
	);
});

test("мост: push пакета и 20 клипов", async () => {
	await withBridge(BUILD_DIR, async (context, id, bridge) => {
		const panel = await openProbe(context, id);
		const inbox = join(bridge.dataDir, "Inbox");

		expect((await probe(panel, "push")).reply.ok).toBe(true);
		const first = readdirSync(inbox);
		expect(first).toHaveLength(1);
		const files = unzipSync(
			new Uint8Array(readFileSync(join(inbox, first[0] ?? ""))),
		);
		expect(
			JSON.stringify(JSON.parse(new TextDecoder().decode(files["words.json"]))),
		).toContain("Проба моста");

		const big = await probe(panel, "push-20");
		expect(big.reply.ok).toBe(true);
		const all = readdirSync(inbox);
		expect(all).toHaveLength(2);
		const second = all.find((f) => f !== first[0]) ?? "";
		const zip = unzipSync(new Uint8Array(readFileSync(join(inbox, second))));
		expect(Object.keys(zip).filter((n) => n.endsWith(".wav"))).toHaveLength(20);
		note("push 20 клипов", `запрос ${big.sentBytes} байт, ${big.ms} мс`);
	});
});

test("мост: посредника нет", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id) => {
			const panel = await openProbe(context, id);
			for (const transport of ["send", "connect"] as const) {
				const result = await probe(panel, "hello", transport);
				expect(result.reply.code).toBe("no-host");
				note(`нет посредника ${transport}`, result.reply.error);
			}
		},
		{ install: false },
	);
});

test("мост: connect держит процесс, send запускает новый на каждый запрос", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id, bridge) => {
			const panel = await openProbe(context, id);
			const base = await afterAutoSync(bridge);
			await probe(panel, "hello", "connect");
			await probe(panel, "hello", "connect");
			expect(base.count("hello")).toBe(base.hello + 2);
			expect(base.count("start")).toBe(base.start + 1);

			await probe(panel, "hello", "send");
			await probe(panel, "hello", "send");
			expect(base.count("hello")).toBe(base.hello + 4);
			expect(base.count("start")).toBe(base.start + 3);
		},
		{ snapshot: syntheticSnapshot(10) },
	);
});

// Этап 27i-c: ключи из «Settings» — и в Words (`keys.put`), только если Words умеет (`"keys"`).
const keysOf = (dataDir: string) => {
	const file = join(dataDir, "keys.json");
	return existsSync(file)
		? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>[])
		: null;
};

test("27i-c: ключ Claude из «Settings» уходит в Words; сноска в «Settings»; ключ не в журнале посредника", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id, bridge) => {
			await chooseProvider(context, id, "anthropic", "sk-ant-e2e-keys");
			await expect
				.poll(() => keysOf(bridge.dataDir), { timeout: 15_000 })
				.toEqual([
					{
						provider: "anthropic",
						address: "https://api.anthropic.com",
						key: "sk-ant-e2e-keys",
						changedAt: expect.any(Number),
					},
				]);
			expect(
				readFileSync(join(bridge.dataDir, "log.jsonl"), "utf8"),
			).not.toContain("sk-ant-e2e-keys");

			const panel = await openProbe(context, id);
			await panel.getByTestId("provider-anthropic").check();
			await expect(panel.getByTestId("keys-to-words")).toContainText(
				"also saved in Words",
			);
		},
		{
			snapshot: syntheticSnapshot(10),
			before: (dataDir) =>
				writeFileSync(
					join(dataDir, "features.json"),
					JSON.stringify(["ai", "keys"]),
				),
		},
	);
});

test("27i-c: Words без keys — ключ ждёт; Words научился — ключ уходит после сверки", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id, bridge) => {
			await chooseProvider(context, id, "gemini", "AIza-e2e-keys");
			const panel = await openProbe(context, id);
			await expect
				.poll(() => bridge.log().filter((l) => l.op === "hello").length)
				.toBeGreaterThan(0);
			await expect(panel.getByTestId("keys-to-words")).toHaveCount(0);
			expect(bridge.log().some((l) => l.op === "keys.put")).toBe(false);
			expect(keysOf(bridge.dataDir)).toBeNull();

			writeFileSync(
				join(bridge.dataDir, "features.json"),
				JSON.stringify(["keys"]),
			);
			// Открыли панель — повод сверить слова с Words: hello принёс `"keys"`.
			await panel.reload();
			await expect
				.poll(() => keysOf(bridge.dataDir), { timeout: 15_000 })
				.toEqual([
					{
						provider: "gemini",
						address: "https://generativelanguage.googleapis.com/v1beta",
						key: "AIza-e2e-keys",
						changedAt: expect.any(Number),
					},
				]);
		},
		{ snapshot: syntheticSnapshot(10) },
	);
});

// Этап М9: ключи общие с Words в обе стороны (`keys.get`, `"keys-get"`, `keysChangedAt`).
interface WordsKey {
	provider: string;
	address: string;
	model?: string;
	key?: string;
	removed?: true;
	changedAt: number;
}
const CLAUDE = { provider: "anthropic", address: "https://api.anthropic.com" };
const GROQ = { provider: "openai", address: "https://api.groq.com/openai/v1" };

/** «Words»: выключатель обмена и ключи. */
const wordsSide = (dataDir: string) => {
	const file = join(dataDir, "words-keys.json");
	const read = () =>
		existsSync(file)
			? (JSON.parse(readFileSync(file, "utf8")) as WordsKey[])
			: [];
	return {
		read,
		write: (keys: WordsKey[]) => writeFileSync(file, JSON.stringify(keys)),
		share: (on: boolean) =>
			writeFileSync(
				join(dataDir, "features.json"),
				JSON.stringify(on ? ["keys", "keys-get"] : ["keys"]),
			),
	};
};

const stored = (panel: Page) =>
	panel.evaluate(() =>
		(
			globalThis as unknown as {
				chrome: {
					storage: { local: { get(): Promise<Record<string, unknown>> } };
				};
			}
		).chrome.storage.local.get(),
	);

/** Первая сверка ждёт загрузку словаря — несколько секунд. Потом связь уже записана. */
const linked = (panel: Page) =>
	expect
		.poll(async () => (await stored(panel))["words-ex:bridge"], {
			timeout: 20_000,
		})
		.toMatchObject({ link: "linked" });

/** Открыть «Settings» заново: с ними панель сверяется с Words. */
const reopen = async (panel: Page) => {
	await panel.reload();
	await panel.getByRole("tab", { name: "Settings" }).click();
};

/** Журналы фона и панели: ни одного ключа. */
function collectLogs(context: import("@playwright/test").BrowserContext) {
	const lines: string[] = [];
	context.on("console", (m) => lines.push(m.text()));
	for (const worker of context.serviceWorkers())
		worker.on("console", (m) => lines.push(m.text()));
	return lines;
}

test("М9: ключ из Words приходит сам; провайдер прежний, обратно ключ не уходит, в журналах его нет", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id, bridge) => {
			const logs = collectLogs(context);
			const panel = await openProbe(context, id);
			await linked(panel);
			await waitStored(panel, {
				"words-ex:anthropic-key": "SECRET-words-claude",
				"words-ex:custom-key": "SECRET-words-groq",
				"words-ex:custom-url": GROQ.address,
				"words-ex:custom-model": "llama",
			});
			const all = await stored(panel);
			expect(all["words-ex:provider"]).toBeUndefined();
			expect(all["words-ex:anthropic-key-at"]).toMatchObject({ at: 1000 });
			expect(all["words-ex:keys-pending"]).toEqual([]);
			await expect(panel.getByTestId("provider-chrome")).toBeChecked();

			// Панель открыта — видит ключи сразу; сноска — про обмен в обе стороны.
			await panel.getByTestId("provider-custom").check();
			await expect(panel.getByTestId("custom-key-state")).toHaveText("✓");
			await expect(panel.getByTestId("custom-url")).toHaveValue(GROQ.address);
			await expect(panel.getByTestId("custom-model")).toHaveValue("llama");
			await expect(panel.getByTestId("keys-to-words")).toContainText(
				"shared with Words",
			);

			// Ничего не изменилось — Words второй раз не будим.
			await reopen(panel);
			await expect
				.poll(() => bridge.log().filter((l) => l.op === "hello").length)
				.toBeGreaterThan(1);
			await panel.waitForTimeout(500);
			const ops = bridge.log().map((l) => l.op);
			expect(ops.filter((op) => op === "keys.get")).toHaveLength(1);
			expect(ops).not.toContain("keys.put");
			expect(logs.join("\n")).toContain("ключи пришли из Words");
			expect(logs.join("\n")).not.toContain("SECRET");
			expect(
				readFileSync(join(bridge.dataDir, "log.jsonl"), "utf8"),
			).not.toContain("SECRET");
		},
		{
			snapshot: syntheticSnapshot(10),
			before: (dataDir) => {
				const words = wordsSide(dataDir);
				words.share(true);
				words.write([
					{ ...CLAUDE, key: "SECRET-words-claude", changedAt: 1000 },
					{
						...GROQ,
						model: "llama",
						key: "SECRET-words-groq",
						changedAt: 2000,
					},
				]);
			},
		},
	);
});

test("М9: смена ключа в обе стороны; старое не затирает новое", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id, bridge) => {
			const words = wordsSide(bridge.dataDir);
			const panel = await openProbe(context, id);
			await linked(panel);
			await waitStored(panel, { "words-ex:anthropic-key": "sk-words-1" });

			// Здесь → Words.
			await panel.getByTestId("provider-anthropic").check();
			await panel.getByTestId("anthropic-key").fill("sk-ex-2");
			await panel.getByTestId("anthropic-key").press("Enter");
			await expect.poll(() => words.read()[0]?.key).toBe("sk-ex-2");
			const at = words.read()[0]?.changedAt ?? 0;
			expect(Date.now() - at).toBeLessThan(60_000);

			// Старый ключ Words (keysChangedAt другой) здешний не затирает.
			words.write([{ ...CLAUDE, key: "sk-words-old", changedAt: at - 1 }]);
			const gets = () => bridge.log().filter((l) => l.op === "keys.get").length;
			const before = gets();
			await reopen(panel);
			await expect.poll(gets).toBeGreaterThan(before);
			await waitStored(panel, { "words-ex:anthropic-key": "sk-ex-2" });

			// Words → здесь, новее.
			words.write([{ ...CLAUDE, key: "sk-words-3", changedAt: at + 1 }]);
			await reopen(panel);
			await waitStored(panel, { "words-ex:anthropic-key": "sk-words-3" });
			expect(bridge.log().filter((l) => l.op === "keys.put")).toHaveLength(1);
		},
		{
			snapshot: syntheticSnapshot(10),
			before: (dataDir) => {
				const words = wordsSide(dataDir);
				words.share(true);
				words.write([{ ...CLAUDE, key: "sk-words-1", changedAt: 1000 }]);
			},
		},
	);
});

test("М9: удаление в обе стороны; удалённое не возвращается", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id, bridge) => {
			const words = wordsSide(bridge.dataDir);
			const gemini = {
				provider: "gemini",
				address: "https://generativelanguage.googleapis.com/v1beta",
			};
			words.write([
				{ ...CLAUDE, key: "sk-words", changedAt: 1000 },
				{ ...gemini, key: "g-words", changedAt: 1000 },
			]);
			const panel = await openProbe(context, id);
			await linked(panel);
			await waitStored(panel, { "words-ex:anthropic-key": "sk-words" });

			// Здесь → Words.
			await panel.getByTestId("provider-anthropic").check();
			await panel.getByTestId("anthropic-key-remove").click();
			await expect(panel.getByTestId("anthropic-key-state")).toHaveText("✕");
			await expect(panel.getByTestId("anthropic-key-remove")).toHaveCount(0);
			await expect
				.poll(() => words.read().find((k) => k.provider === "anthropic"))
				.toMatchObject({ removed: true });

			// Words → здесь: панель открыта, ✓ гаснет сам. Прежний ключ Claude у Words «остался».
			await panel.getByTestId("provider-gemini").check();
			await expect(panel.getByTestId("gemini-key-state")).toHaveText("✓");
			words.write([
				{ ...CLAUDE, key: "sk-words", changedAt: 1000 },
				{ ...gemini, removed: true, changedAt: Date.now() },
			]);
			const other = await openProbe(context, id);
			await expect(panel.getByTestId("gemini-key-state")).toHaveText("✕");
			await waitStored(other, {
				"words-ex:gemini-key": "",
				"words-ex:anthropic-key": "",
			});
		},
		{
			snapshot: syntheticSnapshot(10),
			before: (dataDir) => {
				const words = wordsSide(dataDir);
				words.share(true);
			},
		},
	);
});

test("М9: обмен выключен — ключи Words не приходят, удаление ждёт; включили — обменялись", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id, bridge) => {
			const words = wordsSide(bridge.dataDir);
			await chooseProvider(context, id, "anthropic", "sk-ex");
			await expect
				.poll(() => words.read()[0]?.key, { timeout: 20_000 })
				.toBe("sk-ex");
			const panel = await openProbe(context, id);
			await linked(panel);
			await panel.getByTestId("anthropic-key-remove").click();
			await waitStored(panel, {
				"words-ex:anthropic-key": "",
				"words-ex:keys-pending": ["words-ex:anthropic-key"],
			});
			await reopen(panel);
			await panel.waitForTimeout(500);
			expect(words.read()[0]?.key).toBe("sk-ex");
			expect(bridge.log().some((l) => l.op === "keys.get")).toBe(false);

			words.share(true);
			await reopen(panel);
			await expect.poll(() => words.read()[0]?.removed).toBe(true);
			await waitStored(panel, { "words-ex:keys-pending": [] });
		},
		{
			snapshot: syntheticSnapshot(10),
			before: (dataDir) => {
				const words = wordsSide(dataDir);
				words.share(false);
			},
		},
	);
});

test("М9: Custom API — смена адреса прежний ключ не шлёт, чужой хост место не затирает, без права — «Check connection»", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id, bridge) => {
			const words = wordsSide(bridge.dataDir);
			await chooseProvider(context, id, "custom", "sk-ex", {
				url: "https://llm.example.test/v1",
			});
			const puts = () => bridge.log().filter((l) => l.op === "keys.put").length;
			await expect.poll(puts, { timeout: 20_000 }).toBe(1);
			words.write([
				...words.read(),
				{ ...GROQ, key: "gsk-words", changedAt: Date.now() + 5000 },
			]);

			// В сборке E2E право на все адреса есть — подменяем ответ Chrome.
			await context.addInitScript(() => {
				const { permissions } = (
					globalThis as unknown as {
						chrome: { permissions?: { contains: unknown } };
					}
				).chrome;
				if (permissions) permissions.contains = async () => false;
			});
			const panel = await openProbe(context, id);
			await linked(panel);
			await panel.waitForTimeout(500);
			await waitStored(panel, {
				"words-ex:custom-key": "sk-ex",
				"words-ex:custom-url": "https://llm.example.test/v1",
			});
			await expect(panel.getByTestId("custom-needs-check")).toHaveCount(0);

			// Адрес Groq: прежний ключ под ним не уходит, а ключ Groq из Words встаёт на место.
			await panel.getByTestId("custom-service").selectOption(GROQ.address);
			await waitStored(panel, { "words-ex:custom-url": GROQ.address });
			await reopen(panel);
			await waitStored(panel, { "words-ex:custom-key": "gsk-words" });
			await expect(panel.getByTestId("custom-needs-check")).toBeVisible();
			await expect(panel.getByTestId("custom-model")).toHaveValue("test-model");
			expect(puts()).toBe(1);
			expect(words.read().find((k) => k.address === GROQ.address)?.key).toBe(
				"gsk-words",
			);
		},
		{
			snapshot: syntheticSnapshot(10),
			before: (dataDir) => {
				const words = wordsSide(dataDir);
				words.share(true);
			},
		},
	);
});

// Words нет (посредника нет) — у строки Words кнопка «Install» на репозиторий Words; Words связан —
// вместо неё ✓ (решение пользователя 21.12.2026, DECISIONS п. 301).
test("Words нет — «Install» ведёт на GitHub Words; Words есть — ✓ без кнопки", async () => {
	await withBridge(
		BUILD_DIR,
		async (context, id) => {
			const panel = await openProbe(context, id);
			const install = panel.getByTestId("words-install");
			await expect(install).toBeVisible({ timeout: 20_000 });
			await expect(install).toHaveText("Install");
			await expect(install).toHaveAttribute(
				"href",
				"https://github.com/Ta2-me2/Words",
			);
			await expect(install).toHaveAttribute("target", "_blank");
			await expect(panel.getByTestId("known-state")).toHaveCount(0);
		},
		{ install: false },
	);
	await withBridge(
		BUILD_DIR,
		async (context, id) => {
			const panel = await openProbe(context, id);
			await linked(panel);
			await expect(panel.getByTestId("known-state")).toHaveText("✓");
			await expect(panel.getByTestId("words-install")).toHaveCount(0);
		},
		{ snapshot: syntheticSnapshot(10) },
	);
});
