import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { unzipSync } from "fflate";
import { syntheticSnapshot } from "../../tools/fake-bridge/snapshot";
import { chooseProvider, withBridge } from "./helpers";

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
			writeFileSync(
				join(bridge.dataDir, "features.json"),
				JSON.stringify(["ai", "keys"]),
			);
			await chooseProvider(context, id, "anthropic", "sk-ant-e2e-keys");
			await expect
				.poll(() => keysOf(bridge.dataDir), { timeout: 15_000 })
				.toEqual([
					{
						provider: "anthropic",
						address: "https://api.anthropic.com",
						key: "sk-ant-e2e-keys",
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
		{ snapshot: syntheticSnapshot(10) },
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
					},
				]);
		},
		{ snapshot: syntheticSnapshot(10) },
	);
});
