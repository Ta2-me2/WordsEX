import { describe, expect, it, vi } from "vitest";
import {
	ANTHROPIC_KEY,
	BRIDGE_KEY,
	CUSTOM_KEY,
	CUSTOM_MODEL_KEY,
	CUSTOM_URL_KEY,
	GEMINI_KEY,
	PROVIDER_KEY,
} from "../../src/adapters/settings";
import {
	KEYS_PENDING_KEY,
	type KeyName,
	type KeyStore,
	knownKeys,
	markKey,
	saveKey,
	type Values,
} from "../../src/adapters/words/key-marks";
import {
	canGetKeys,
	canSendKeys,
	createKeySync,
	KEYS_SEEN_KEY,
} from "../../src/adapters/words/key-sync";
import type { KeyItem, KeyKnown } from "../../src/adapters/words/native-bridge";
import type { BridgeResult } from "../../src/core/ports";

// Ключи API — общие с Words (27i-c, М9): время правки, очередь имён, отправка и приём.

const SEND = { link: "linked", features: ["ai", "keys"] };
const both = (keysChangedAt: number) => ({
	link: "linked",
	features: ["keys", "keys-get"],
	keysChangedAt,
});
const CLAUDE = {
	provider: "anthropic" as const,
	address: "https://api.anthropic.com",
};
const GEMINI = {
	provider: "gemini" as const,
	address: "https://generativelanguage.googleapis.com/v1beta",
};
const GROQ = {
	provider: "openai" as const,
	address: "https://api.groq.com/openai/v1",
};
const OPENAI = {
	provider: "openai" as const,
	address: "https://api.openai.com/v1",
};

type Put = (items: KeyItem[]) => Promise<BridgeResult<{ saved: number }>>;
type Pull = (
	known: KeyKnown[],
) => Promise<BridgeResult<{ items: KeyItem[]; keysChangedAt: number }>>;

/** Хранилище с `onChanged`, как у Chrome: свои записи фона тоже будят слушателя. */
function setup(initial: Values, fns: { put?: Put; pull?: Pull } = {}) {
	const data: Values = { ...initial };
	const logs: string[] = [];
	const jobs: Promise<void>[] = [];
	const put = vi.fn<Put>(
		fns.put ??
			(async (items) => ({ ok: true, value: { saved: items.length } })),
	);
	const pull = vi.fn<Pull>(
		fns.pull ??
			(async () => ({ ok: true, value: { items: [], keysChangedAt: 0 } })),
	);
	let gate: Promise<unknown> = Promise.resolve();
	const store: KeyStore = {
		get: async (keys) =>
			Object.fromEntries(
				keys.filter((k) => k in data).map((k) => [k, data[k]]),
			),
		set: async (values) => {
			const changes: Record<string, { newValue?: unknown }> = {};
			for (const [k, v] of Object.entries(values)) {
				// Как Chrome: та же запись — не изменение.
				if (JSON.stringify(data[k]) !== JSON.stringify(v))
					changes[k] = { newValue: v };
				data[k] = v;
			}
			jobs.push(sync.changed(changes));
		},
		lock: (job) => {
			const next = gate.then(job, job);
			gate = next.catch(() => undefined);
			return next;
		},
	};
	const sync = createKeySync({
		store,
		link: async () => data[BRIDGE_KEY],
		put,
		pull,
		log: (m) => logs.push(m),
	});
	const settle = async () => {
		for (let n = -1; n !== jobs.length; ) {
			n = jobs.length;
			await Promise.all(jobs);
		}
	};
	return {
		data,
		store,
		sync,
		put,
		pull,
		logs,
		settle,
		type: async (name: KeyName, key: string, at: number) => {
			await saveKey(store, name, key, () => at);
			await settle();
		},
		url: async (url: string) => {
			await store.set({ [CUSTOM_URL_KEY]: url });
			await settle();
		},
		flush: async () => {
			await sync.flush();
			await settle();
		},
		start: async () => {
			await sync.start();
			await settle();
		},
		mark: (name: KeyName) => data[markKey(name)],
		pending: () => data[KEYS_PENDING_KEY],
	};
}

/** Words отвечает этими записями. */
const gives =
	(items: KeyItem[], keysChangedAt = 5000): Pull =>
	async () => ({ ok: true, value: { items, keysChangedAt } });

/** Своя очередь пуста, обмен включён. */
const shared = (extra: Values = {}): Values => ({
	[BRIDGE_KEY]: both(5000),
	[KEYS_PENDING_KEY]: [],
	...extra,
});

describe("что умеет мост", () => {
	it("keys — отправка, keys-get — обмен в обе стороны; без связи — ничего", () => {
		expect(canSendKeys(SEND)).toBe(true);
		expect(canGetKeys(SEND)).toBe(false);
		expect(canGetKeys(both(1))).toBe(true);
		for (const link of [
			{ link: "linked" },
			{ link: "linked", features: ["ai"] },
			{ link: "absent" },
			undefined,
		]) {
			expect(canSendKeys(link)).toBe(false);
			expect(canGetKeys(link)).toBe(false);
		}
	});
});

describe("отправка", () => {
	it("без keys у моста ключ ждёт в очереди именем; научился — уходит с временем правки", async () => {
		const t = setup({ [BRIDGE_KEY]: { link: "linked" } });
		await t.type(ANTHROPIC_KEY, " sk-ant-1 ", 1000);
		expect(t.put).not.toHaveBeenCalled();
		expect(t.data[ANTHROPIC_KEY]).toBe("sk-ant-1");
		expect(t.pending()).toEqual([ANTHROPIC_KEY]);

		t.data[BRIDGE_KEY] = SEND;
		await t.flush();
		expect(t.put).toHaveBeenCalledExactlyOnceWith([
			{ ...CLAUDE, key: "sk-ant-1", changedAt: 1000 },
		]);
		expect(t.pending()).toEqual([]);
		expect(t.pull).not.toHaveBeenCalled();
	});

	it("связь есть — правка уходит сразу, один раз", async () => {
		const t = setup({ [BRIDGE_KEY]: SEND, [KEYS_PENDING_KEY]: [] });
		await t.type(GEMINI_KEY, "g", 1000);
		await t.flush();
		expect(t.put).toHaveBeenCalledTimes(1);
	});

	it("ключи до М9: время 0, по записи на провайдера, у Custom API адрес и модель; только раз", async () => {
		const t = setup({
			[BRIDGE_KEY]: SEND,
			[ANTHROPIC_KEY]: "a",
			[GEMINI_KEY]: " g ",
			[CUSTOM_KEY]: "c",
			[CUSTOM_URL_KEY]: "https://api.groq.com/openai/v1/",
			[CUSTOM_MODEL_KEY]: "llama",
		});
		await t.start();
		await t.start();
		expect(t.put.mock.calls).toEqual([
			[
				[
					{ ...CLAUDE, key: "a", changedAt: 0 },
					{ ...GEMINI, key: "g", changedAt: 0 },
					{ ...GROQ, model: "llama", key: "c", changedAt: 0 },
				],
			],
		]);
		expect(t.pending()).toEqual([]);
	});

	it("ключ, введённый при 27i-c (очередь уже есть), получает отметку и не уходит снова", async () => {
		const t = setup({
			[BRIDGE_KEY]: SEND,
			[KEYS_PENDING_KEY]: [],
			[ANTHROPIC_KEY]: "a",
		});
		await t.start();
		expect(t.mark(ANTHROPIC_KEY)).toEqual({ at: 0, address: "" });
		expect(t.put).not.toHaveBeenCalled();
	});

	it("время правки растёт, даже если часы перевели назад", async () => {
		const t = setup({});
		await t.type(ANTHROPIC_KEY, "a", 2000);
		await t.type(ANTHROPIC_KEY, "b", 1000);
		expect(t.mark(ANTHROPIC_KEY)).toMatchObject({ at: 2001 });
	});

	it("мост ответил ошибкой — очередь осталась, keys.get не зовётся", async () => {
		const t = setup(shared(), {
			put: async () => ({ ok: false, code: "no-words", error: "нет" }),
		});
		await t.type(GEMINI_KEY, "AIza-secret", 1000);
		await t.flush();
		expect(t.pending()).toEqual([GEMINI_KEY]);
		expect(t.pull).not.toHaveBeenCalled();
		expect(t.logs.join("\n")).toContain("no-words");
	});

	it("Words применил не всё (у него новее) — из очереди уходит всё", async () => {
		const t = setup(
			{ [BRIDGE_KEY]: SEND },
			{ put: async () => ({ ok: true, value: { saved: 0 } }) },
		);
		await t.type(ANTHROPIC_KEY, "a", 1000);
		expect(t.pending()).toEqual([]);
	});

	it("негодный ключ и ключ без адреса не блокируют остальные", async () => {
		const t = setup({
			[BRIDGE_KEY]: SEND,
			[ANTHROPIC_KEY]: "a\u0000b",
			[GEMINI_KEY]: "g",
			[CUSTOM_KEY]: "c",
			[CUSTOM_URL_KEY]: "http://example.com",
		});
		await t.start();
		expect(t.put).toHaveBeenCalledExactlyOnceWith([
			{ ...GEMINI, key: "g", changedAt: 0 },
		]);
		expect(t.pending()).toEqual([]);
	});

	it("ключ сменили, пока шла отправка, — уходит и новый", async () => {
		let edit: (() => Promise<void>) | null = null;
		const t = setup(
			{ [BRIDGE_KEY]: SEND },
			{
				put: async (items) => {
					await edit?.();
					return { ok: true, value: { saved: items.length } };
				},
			},
		);
		edit = async () => {
			edit = null;
			await saveKey(t.store, ANTHROPIC_KEY, "new", () => 2000);
		};
		await t.type(ANTHROPIC_KEY, "old", 1000);
		expect(t.put.mock.calls.map(([items]) => items[0]?.key)).toEqual([
			"old",
			"new",
		]);
		expect(t.pending()).toEqual([]);
	});
});

describe("удаление", () => {
	it("отметка остаётся, ключ стёрт; уходит removed без ключа", async () => {
		const t = setup(shared());
		await t.type(ANTHROPIC_KEY, "a", 1000);
		await t.type(ANTHROPIC_KEY, "", 2000);
		expect(t.data[ANTHROPIC_KEY]).toBe("");
		expect(t.mark(ANTHROPIC_KEY)).toEqual({
			at: 2000,
			address: "",
			removed: true,
		});
		expect(t.put).toHaveBeenLastCalledWith([
			{ ...CLAUDE, removed: true, changedAt: 2000 },
		]);
	});

	it("без keys-get ждёт в очереди, отметка есть; включили — уходит", async () => {
		const t = setup({ [BRIDGE_KEY]: SEND });
		await t.type(ANTHROPIC_KEY, "a", 1000);
		await t.type(ANTHROPIC_KEY, "", 2000);
		expect(t.put).toHaveBeenCalledTimes(1);
		expect(t.pending()).toEqual([ANTHROPIC_KEY]);
		expect(t.mark(ANTHROPIC_KEY)).toMatchObject({ removed: true, at: 2000 });

		t.data[BRIDGE_KEY] = both(1000);
		await t.flush();
		expect(t.put).toHaveBeenLastCalledWith([
			{ ...CLAUDE, removed: true, changedAt: 2000 },
		]);
		expect(t.pending()).toEqual([]);
	});

	it("идёт в known: Words не заполнит место снова; ключей в known нет", async () => {
		const t = setup(shared());
		await t.type(ANTHROPIC_KEY, "a", 1000);
		await t.type(ANTHROPIC_KEY, "", 2000);
		await t.type(GEMINI_KEY, "g-secret", 3000);
		await t.url(GROQ.address);
		await t.type(CUSTOM_KEY, "c-secret", 3500);
		await t.type(CUSTOM_KEY, "", 4000);
		await t.flush();
		expect(t.pull).toHaveBeenCalledExactlyOnceWith([
			{ ...CLAUDE, changedAt: 2000 },
			{ ...GEMINI, changedAt: 3000 },
			{ ...GROQ, changedAt: 4000 },
		]);
	});

	it("удалили и стёрли адрес — прежний хост в known остаётся", async () => {
		const t = setup(shared());
		await t.url(GROQ.address);
		await t.type(CUSTOM_KEY, "c", 1000);
		await t.type(CUSTOM_KEY, "", 2000);
		await t.url("");
		expect(knownKeys(t.data)).toEqual([{ ...GROQ, changedAt: 2000 }]);
	});

	it("нечего удалять — отметки и отправки нет", async () => {
		const t = setup(shared());
		await t.type(ANTHROPIC_KEY, "", 1000);
		expect(t.mark(ANTHROPIC_KEY)).toBeUndefined();
		expect(t.put).not.toHaveBeenCalled();
	});
});

describe("Custom API: ключ принадлежит хосту", () => {
	const custom = shared({
		[CUSTOM_KEY]: "gsk",
		[CUSTOM_URL_KEY]: GROQ.address,
		[CUSTOM_MODEL_KEY]: "llama",
		[markKey(CUSTOM_KEY)]: { at: 1000, address: GROQ.address },
	});

	it("смена адреса или модели ничего не шлёт и время не меняет", async () => {
		const t = setup(custom);
		await t.url(OPENAI.address);
		await t.store.set({ [CUSTOM_MODEL_KEY]: "gpt" });
		await t.settle();
		await t.flush();
		expect(t.put).not.toHaveBeenCalled();
		expect(t.mark(CUSTOM_KEY)).toEqual({ at: 1000, address: GROQ.address });
	});

	it("новый ключ под новым адресом уходит под ним", async () => {
		const t = setup(custom);
		await t.url(OPENAI.address);
		await t.type(CUSTOM_KEY, "sk-oa", 2000);
		expect(t.put).toHaveBeenCalledExactlyOnceWith([
			{ ...OPENAI, model: "llama", key: "sk-oa", changedAt: 2000 },
		]);
	});

	it("ключ ждал отправки, адрес сменили — уходит под своим хостом, без чужой модели", async () => {
		const t = setup({ ...custom, [BRIDGE_KEY]: { link: "absent" } });
		await t.type(CUSTOM_KEY, "gsk-2", 2000);
		await t.url(OPENAI.address);
		t.data[BRIDGE_KEY] = SEND;
		await t.flush();
		expect(t.put).toHaveBeenCalledExactlyOnceWith([
			{ ...GROQ, key: "gsk-2", changedAt: 2000 },
		]);
	});

	it("ключ ввели раньше адреса — первый годный адрес становится его", async () => {
		const t = setup(shared());
		await t.type(CUSTOM_KEY, "gsk", 1000);
		expect(t.put).not.toHaveBeenCalled();
		await t.url("http://example.com");
		await t.url(GROQ.address);
		expect(t.put).toHaveBeenCalledExactlyOnceWith([
			{ ...GROQ, key: "gsk", changedAt: 1000 },
		]);
	});

	it("удалили прежний ключ, когда адрес уже другой, — в Words не уходит и место не заполняется", async () => {
		const t = setup(custom);
		await t.url(OPENAI.address);
		await t.type(CUSTOM_KEY, "", 2000);
		expect(t.put).not.toHaveBeenCalled();
		expect(knownKeys(t.data)).toEqual([{ ...OPENAI, changedAt: 2000 }]);
	});

	it("адрес без ключа — место занято: known с временем 0", () => {
		expect(
			knownKeys({ [CUSTOM_URL_KEY]: "http://localhost:11434/v1" }),
		).toEqual([
			{
				provider: "openai",
				address: "http://localhost:11434/v1",
				changedAt: 0,
			},
		]);
	});
});

describe("приём", () => {
	it("новее — применяется с временем из ответа и обратно не уходит", async () => {
		const t = setup(shared(), {
			pull: gives([{ ...CLAUDE, key: "sk-words", changedAt: 4000 }]),
		});
		await t.type(ANTHROPIC_KEY, "a", 1000);
		t.put.mockClear();
		await t.flush();
		expect(t.data[ANTHROPIC_KEY]).toBe("sk-words");
		expect(t.mark(ANTHROPIC_KEY)).toMatchObject({ at: 4000, quiet: true });
		expect(t.pending()).toEqual([]);
		await t.flush();
		expect(t.put).not.toHaveBeenCalled();
		// Перезапуск фона петли тоже не делает.
		await t.start();
		expect(t.put).not.toHaveBeenCalled();
	});

	it("старее и той же минуты — не применяется", async () => {
		for (const changedAt of [999, 1000]) {
			const t = setup(shared(), {
				pull: gives([{ ...CLAUDE, key: "old", changedAt }]),
			});
			await t.type(ANTHROPIC_KEY, "a", 1000);
			await t.flush();
			expect(t.data[ANTHROPIC_KEY]).toBe("a");
		}
	});

	it("ключ до М9 (время 0) уступает ключу Words", async () => {
		const t = setup(
			{ [BRIDGE_KEY]: both(5000), [ANTHROPIC_KEY]: "a" },
			{
				put: async () => ({ ok: true, value: { saved: 0 } }),
				pull: gives([{ ...CLAUDE, key: "sk-words", changedAt: 700 }]),
			},
		);
		await t.start();
		await t.flush();
		expect(t.data[ANTHROPIC_KEY]).toBe("sk-words");
	});

	it("удаление из Words стирает ключ; отметка — с его временем", async () => {
		const t = setup(shared(), {
			pull: gives([{ ...GEMINI, removed: true, changedAt: 4000 }]),
		});
		await t.type(GEMINI_KEY, "g", 1000);
		t.put.mockClear();
		await t.flush();
		expect(t.data[GEMINI_KEY]).toBe("");
		expect(t.mark(GEMINI_KEY)).toMatchObject({ at: 4000, removed: true });
		expect(t.put).not.toHaveBeenCalled();
		// Введённый потом ключ снова уходит.
		await t.type(GEMINI_KEY, "g2", 5000);
		expect(t.put).toHaveBeenCalledExactlyOnceWith([
			{ ...GEMINI, key: "g2", changedAt: 5000 },
		]);
	});

	it("удалённый здесь ключ старый ключ Words не возвращает, новый — возвращает", async () => {
		const t = setup(shared(), {
			pull: gives([{ ...CLAUDE, key: "sk-old", changedAt: 1500 }]),
		});
		await t.type(ANTHROPIC_KEY, "a", 1000);
		await t.type(ANTHROPIC_KEY, "", 2000);
		await t.flush();
		expect(t.data[ANTHROPIC_KEY]).toBe("");

		t.pull.mockImplementation(
			gives([{ ...CLAUDE, key: "sk-new", changedAt: 2500 }], 6000),
		);
		t.data[BRIDGE_KEY] = both(6000);
		await t.flush();
		expect(t.data[ANTHROPIC_KEY]).toBe("sk-new");
	});

	it("keysChangedAt прежний — Words не спрашиваем; новый или другой хост Custom API — спрашиваем", async () => {
		const t = setup(shared());
		t.pull.mockImplementation(gives([], 5000));
		await t.flush();
		await t.flush();
		expect(t.pull).toHaveBeenCalledTimes(1);
		await t.url(GROQ.address);
		await t.flush();
		expect(t.pull).toHaveBeenCalledTimes(2);
		t.data[BRIDGE_KEY] = both(6000);
		await t.flush();
		expect(t.pull).toHaveBeenCalledTimes(3);
	});

	it("пустое место Custom API заполнилось — второй раз Words не будим; адрес сменили, пока ждали, — спросим", async () => {
		const groq = { ...GROQ, key: "gsk", changedAt: 4000 };
		const t = setup(shared(), { pull: gives([groq]) });
		await t.flush();
		await t.flush();
		expect(t.pull).toHaveBeenCalledTimes(1);

		const moved = setup(shared());
		moved.pull.mockImplementation(async () => {
			moved.data[CUSTOM_URL_KEY] = OPENAI.address;
			return { ok: true, value: { items: [groq], keysChangedAt: 5000 } };
		});
		await moved.flush();
		expect(moved.data[CUSTOM_KEY]).toBeUndefined();
		await moved.flush();
		expect(moved.pull).toHaveBeenCalledTimes(2);
	});

	it("keys-off и Words без keys-get — молча ничего", async () => {
		const off = setup(shared(), {
			pull: async () => ({ ok: false, code: "keys-off", error: "x" }),
		});
		await off.flush();
		expect(off.logs).toEqual([]);
		expect(off.data[KEYS_SEEN_KEY]).toBeUndefined();

		const old = setup(shared({ [BRIDGE_KEY]: SEND }));
		await old.flush();
		expect(old.pull).not.toHaveBeenCalled();
		expect(old.logs).toEqual([]);
	});

	it("пока ждали ответ, ключ ввели здесь — пришедшее не применяется, правка уходит", async () => {
		let edit: (() => Promise<void>) | null = null;
		const t = setup(shared(), {
			pull: async () => {
				await edit?.();
				return {
					ok: true,
					// Время Words впереди: решает не оно, а то, что ключ правили здесь.
					value: {
						items: [
							{ ...CLAUDE, key: "sk-words", changedAt: 9000 },
							{ ...GEMINI, key: "g-words", changedAt: 9000 },
						],
						keysChangedAt: 9000,
					},
				};
			},
		});
		edit = () => saveKey(t.store, ANTHROPIC_KEY, "mine", () => 6000);
		await t.flush();
		expect(t.data[ANTHROPIC_KEY]).toBe("mine");
		expect(t.data[GEMINI_KEY]).toBe("g-words");
		expect(t.put).toHaveBeenCalledExactlyOnceWith([
			{ ...CLAUDE, key: "mine", changedAt: 6000 },
		]);
		// Ответ применён не весь: в следующий раз спросим снова.
		expect(t.data[KEYS_SEEN_KEY]).toBeUndefined();
	});

	it("пока ждали ответ, ключ удалили здесь — он не возвращается", async () => {
		let edit: (() => Promise<void>) | null = null;
		const t = setup(shared(), {
			pull: async () => {
				await edit?.();
				return {
					ok: true,
					value: {
						items: [{ ...CLAUDE, key: "sk-words", changedAt: 9000 }],
						keysChangedAt: 9000,
					},
				};
			},
		});
		await t.type(ANTHROPIC_KEY, "a", 1000);
		edit = () => saveKey(t.store, ANTHROPIC_KEY, "", () => 6000);
		await t.flush();
		expect(t.data[ANTHROPIC_KEY]).toBe("");
	});

	it("чужой хост Claude и негодный ключ — мимо", async () => {
		const t = setup(shared(), {
			pull: gives([
				{
					...CLAUDE,
					address: "https://proxy.example",
					key: "x",
					changedAt: 4000,
				},
				{ ...GEMINI, key: " g ", changedAt: 4000 },
				{ ...GEMINI, key: "", changedAt: 4000 },
				{ ...GEMINI, changedAt: 4000 },
			]),
		});
		await t.flush();
		expect(t.data[ANTHROPIC_KEY]).toBeUndefined();
		expect(t.data[GEMINI_KEY]).toBeUndefined();
	});

	it("выбранный провайдер и модель перевода не меняются", async () => {
		const t = setup(
			shared({ [PROVIDER_KEY]: "chrome", "words-ex:gemini-model": "m" }),
			{
				pull: gives([
					{ ...GEMINI, key: "g", model: "gemini-x", changedAt: 4000 },
					{ ...GROQ, key: "gsk", model: "llama", changedAt: 4000 },
				]),
			},
		);
		await t.flush();
		expect(t.data[GEMINI_KEY]).toBe("g");
		expect(t.data[PROVIDER_KEY]).toBe("chrome");
		expect(t.data["words-ex:gemini-model"]).toBe("m");
	});
});

describe("приём: Custom API", () => {
	const item = { ...GROQ, model: "llama", key: "gsk-words", changedAt: 4000 };
	const receive = async (extra: Values, one: KeyItem = item) => {
		const t = setup(shared(extra), { pull: gives([one]) });
		await t.flush();
		return {
			key: t.data[CUSTOM_KEY],
			url: t.data[CUSTOM_URL_KEY],
			model: t.data[CUSTOM_MODEL_KEY],
			put: t.put.mock.calls.length,
		};
	};

	it("пустое место получает адрес, модель и ключ", async () => {
		expect(await receive({})).toEqual({
			key: "gsk-words",
			url: GROQ.address,
			model: "llama",
			put: 0,
		});
	});

	it("тот же хост — только ключ", async () => {
		expect(
			await receive({
				[CUSTOM_KEY]: "gsk",
				[CUSTOM_URL_KEY]: "https://api.groq.com/other/v1",
				[CUSTOM_MODEL_KEY]: "qwen",
				[markKey(CUSTOM_KEY)]: { at: 1000, address: GROQ.address },
			}),
		).toEqual({
			key: "gsk-words",
			url: "https://api.groq.com/other/v1",
			model: "qwen",
			put: 0,
		});
	});

	it("чужой хост занятое место не затирает: ни с ключом, ни только с адресом, ни с недописанным", async () => {
		for (const values of [
			{
				[CUSTOM_KEY]: "sk",
				[CUSTOM_URL_KEY]: OPENAI.address,
				[markKey(CUSTOM_KEY)]: { at: 1000, address: OPENAI.address },
			},
			{ [CUSTOM_URL_KEY]: "http://localhost:11434/v1" },
			{ [CUSTOM_URL_KEY]: "api.openai.com" },
			{ [CUSTOM_KEY]: "sk", [markKey(CUSTOM_KEY)]: { at: 1, address: "" } },
		] as Values[])
			expect(await receive(values)).toEqual({
				key: values[CUSTOM_KEY],
				url: values[CUSTOM_URL_KEY],
				model: undefined,
				put: 0,
			});
	});

	it("адрес сменили на Groq, ключ остался от OpenAI — ключ Groq из Words встаёт на место", async () => {
		const values = {
			[CUSTOM_KEY]: "sk-oa",
			[CUSTOM_URL_KEY]: GROQ.address,
			[CUSTOM_MODEL_KEY]: "m",
			[markKey(CUSTOM_KEY)]: { at: 9000, address: OPENAI.address },
		};
		expect(await receive(values)).toMatchObject({
			key: "gsk-words",
			model: "m",
		});
		// А удаление ключа Groq чужой ключ не трогает.
		expect(
			await receive(values, { ...GROQ, removed: true, changedAt: 4000 }),
		).toMatchObject({ key: "sk-oa" });
	});

	it("удаление стирает ключ, адрес и модель остаются", async () => {
		expect(
			await receive(
				{
					[CUSTOM_KEY]: "gsk",
					[CUSTOM_URL_KEY]: GROQ.address,
					[CUSTOM_MODEL_KEY]: "llama",
					[markKey(CUSTOM_KEY)]: { at: 1000, address: GROQ.address },
				},
				{ ...GROQ, removed: true, changedAt: 4000 },
			),
		).toEqual({ key: "", url: GROQ.address, model: "llama", put: 0 });
	});

	it("http не на этом Mac — мимо", async () => {
		expect(
			await receive({}, { ...item, address: "http://llm.example/v1" }),
		).toMatchObject({ key: undefined, url: undefined });
	});
});

describe("журналы", () => {
	it("только имена провайдеров и коды; исключение — без текста", async () => {
		const t = setup(shared(), {
			pull: gives([{ ...GEMINI, key: "SECRET-g", changedAt: 4000 }]),
		});
		await t.type(ANTHROPIC_KEY, "SECRET-a", 1000);
		await t.flush();
		expect(t.logs).toEqual([
			"[Words EX] ключи ушли в Words: anthropic",
			"[Words EX] ключи пришли из Words: gemini",
		]);

		const broken = setup(shared(), {
			put: async (items) => {
				throw new TypeError(`не вышло: ${items[0]?.key}`);
			},
		});
		await broken.type(ANTHROPIC_KEY, "SECRET-a", 1000);
		expect(broken.logs).toEqual(["[Words EX] ключи: сбой TypeError"]);
		expect(JSON.stringify(broken.pending())).not.toContain("SECRET");
	});
});
