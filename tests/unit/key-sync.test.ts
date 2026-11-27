import { describe, expect, it, vi } from "vitest";
import {
	ANTHROPIC_KEY,
	BRIDGE_KEY,
	CUSTOM_KEY,
	CUSTOM_MODEL_KEY,
	CUSTOM_URL_KEY,
	GEMINI_KEY,
} from "../../src/adapters/settings";
import {
	canSendKeys,
	createKeySync,
	KEYS_PENDING_KEY,
} from "../../src/adapters/words/key-sync";
import type { KeyItem } from "../../src/adapters/words/native-bridge";
import type { BridgeResult } from "../../src/core/ports";

// Ключи из «Settings» — и в Words (27i-c): очередь имён, отправка при связи с `"keys"`.

const LINKED = { link: "linked", features: ["ai", "keys"] };

function setup(
	initial: Record<string, unknown>,
	put: (items: KeyItem[]) => Promise<BridgeResult<{ saved: number }>> = async (
		items,
	) => ({ ok: true, value: { saved: items.length } }),
) {
	const store: Record<string, unknown> = { ...initial };
	const logs: string[] = [];
	const putFn = vi.fn(put);
	const sync = createKeySync({
		get: async (keys) =>
			Object.fromEntries(
				keys.filter((k) => k in store).map((k) => [k, store[k]]),
			),
		set: async (values) => {
			Object.assign(store, values);
		},
		link: async () => store[BRIDGE_KEY],
		put: putFn,
		log: (m) => logs.push(m),
	});
	return { store, sync, put: putFn, logs };
}

describe("canSendKeys", () => {
	it("только связь с features ⊇ keys", () => {
		expect(canSendKeys(LINKED)).toBe(true);
		expect(canSendKeys({ link: "linked" })).toBe(false);
		expect(canSendKeys({ link: "linked", features: ["ai"] })).toBe(false);
		expect(canSendKeys({ link: "absent" })).toBe(false);
		expect(canSendKeys(undefined)).toBe(false);
	});
});

describe("createKeySync", () => {
	it("без keys у моста — ничего не уходит, имя ждёт в очереди", async () => {
		const t = setup({ [BRIDGE_KEY]: { link: "linked" } });
		await t.sync.changed({ [ANTHROPIC_KEY]: { newValue: "sk-ant-1" } });
		t.store[ANTHROPIC_KEY] = "sk-ant-1";
		expect(t.put).not.toHaveBeenCalled();
		expect(t.store[KEYS_PENDING_KEY]).toEqual([ANTHROPIC_KEY]);

		// Связь с Words, который умеет ключи, — очередь уходит.
		t.store[BRIDGE_KEY] = LINKED;
		await t.sync.flush();
		expect(t.put).toHaveBeenCalledWith([
			{
				provider: "anthropic",
				address: "https://api.anthropic.com",
				key: "sk-ant-1",
			},
		]);
		expect(t.store[KEYS_PENDING_KEY]).toEqual([]);
	});

	it("запись по каждому провайдеру; Custom API — адрес нормализован, с моделью", async () => {
		const t = setup({
			[BRIDGE_KEY]: LINKED,
			[ANTHROPIC_KEY]: "a",
			[GEMINI_KEY]: " g ",
			[CUSTOM_KEY]: "c",
			[CUSTOM_URL_KEY]: "https://api.groq.com/openai/v1/",
			[CUSTOM_MODEL_KEY]: "llama",
		});
		await t.sync.start();
		expect(t.put).toHaveBeenCalledTimes(1);
		expect(t.put.mock.calls[0]?.[0]).toEqual([
			{ provider: "anthropic", address: "https://api.anthropic.com", key: "a" },
			{
				provider: "gemini",
				address: "https://generativelanguage.googleapis.com/v1beta",
				key: "g",
			},
			{
				provider: "openai",
				address: "https://api.groq.com/openai/v1",
				model: "llama",
				key: "c",
			},
		]);
		expect(t.store[KEYS_PENDING_KEY]).toEqual([]);
	});

	it("первый запуск ставит в очередь сохранённые ключи только один раз", async () => {
		const t = setup({ [BRIDGE_KEY]: LINKED, [GEMINI_KEY]: "g" });
		await t.sync.start();
		await t.sync.start();
		expect(t.put).toHaveBeenCalledTimes(1);
	});

	it("мост ответил ошибкой — очередь осталась; без значения ключа в журнале", async () => {
		const t = setup({ [BRIDGE_KEY]: LINKED }, async () => ({
			ok: false,
			code: "no-words",
			error: "Words не запустился",
		}));
		t.store[GEMINI_KEY] = "AIza-secret";
		await t.sync.changed({ [GEMINI_KEY]: { newValue: "AIza-secret" } });
		expect(t.put).toHaveBeenCalledTimes(1);
		expect(t.store[KEYS_PENDING_KEY]).toEqual([GEMINI_KEY]);
		expect(t.logs.join("\n")).not.toContain("AIza-secret");
		expect(t.logs.join("\n")).toContain("no-words");
	});

	it("журнал — только имена провайдеров", async () => {
		const t = setup({ [BRIDGE_KEY]: LINKED, [ANTHROPIC_KEY]: "sk-ant-secret" });
		await t.sync.changed({ [ANTHROPIC_KEY]: { newValue: "sk-ant-secret" } });
		expect(t.logs).toEqual(["[Words EX] ключи ушли в Words: anthropic"]);
	});

	it("пустой ключ и Custom API без адреса — не отправляются и уходят из очереди", async () => {
		const t = setup({
			[BRIDGE_KEY]: LINKED,
			[KEYS_PENDING_KEY]: [ANTHROPIC_KEY, CUSTOM_KEY],
			[CUSTOM_KEY]: "c",
			[CUSTOM_URL_KEY]: "http://example.com",
		});
		await t.sync.flush();
		expect(t.put).not.toHaveBeenCalled();
		expect(t.store[KEYS_PENDING_KEY]).toEqual([]);
	});

	it("смена адреса Custom API при сохранённом ключе — ключ уходит снова, под новый хост", async () => {
		const t = setup({
			[BRIDGE_KEY]: LINKED,
			[KEYS_PENDING_KEY]: [],
			[CUSTOM_KEY]: "c",
			[CUSTOM_URL_KEY]: "https://openrouter.ai/api/v1",
		});
		await t.sync.changed({
			[CUSTOM_URL_KEY]: { newValue: "https://openrouter.ai/api/v1" },
		});
		expect(t.put.mock.calls[0]?.[0]).toEqual([
			{ provider: "openai", address: "https://openrouter.ai/api/v1", key: "c" },
		]);
	});

	it("ключ сменили, пока шла отправка — остаётся в очереди", async () => {
		let store: Record<string, unknown> = {};
		const t = setup(
			{ [BRIDGE_KEY]: LINKED, [ANTHROPIC_KEY]: "old" },
			async (items) => {
				store[ANTHROPIC_KEY] = "new";
				return { ok: true, value: { saved: items.length } };
			},
		);
		store = t.store;
		await t.sync.changed({ [ANTHROPIC_KEY]: { newValue: "old" } });
		expect(t.store[KEYS_PENDING_KEY]).toEqual([ANTHROPIC_KEY]);
	});
});
