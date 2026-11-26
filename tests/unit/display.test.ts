import { describe, expect, it, vi } from "vitest";
import {
	DEFAULT_DISPLAY,
	isKnownHighlight,
	loadDisplay,
	type SettingsStore,
} from "../../src/core/display";

function memory(initial: Record<string, unknown> = {}) {
	const data = { ...initial };
	const store: SettingsStore = {
		get: async (key) => data[key],
		set: vi.fn(async (key: string, value: unknown) => {
			data[key] = value;
		}),
	};
	return { store, data };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("loadDisplay", () => {
	it("по умолчанию — размыт", async () => {
		const { store } = memory();
		const display = loadDisplay(store);
		expect(DEFAULT_DISPLAY).toBe("blur");
		expect(display.value).toBe("blur");
		await flush();
		expect(display.value).toBe("blur");
		expect(store.set).not.toHaveBeenCalled();
	});

	it("сохранённый способ читается", async () => {
		const display = loadDisplay(memory({ "words-ex:display": "hidden" }).store);
		await flush();
		expect(display.value).toBe("hidden");
	});

	it("мусор в хранилище — по умолчанию", async () => {
		const display = loadDisplay(memory({ "words-ex:display": 42 }).store);
		await flush();
		expect(display.value).toBe("blur");
	});

	it("вкладка ничего не пишет: способ выбирают в «Настройках» (этап 3c)", async () => {
		const { store } = memory({ "words-ex:display": "open" });
		loadDisplay(store);
		await flush();
		expect(store.set).not.toHaveBeenCalled();
	});

	it("панель поменяла способ — вкладка подхватывает на лету", async () => {
		const { store, data } = memory({ "words-ex:display": "hidden" });
		let changed = () => {};
		const display = loadDisplay(store, (cb) => {
			changed = cb;
		});
		await flush();
		expect(display.value).toBe("hidden");
		data["words-ex:display"] = "open";
		changed();
		await flush();
		expect(display.value).toBe("open");
	});

	it("без хранилища — по умолчанию", () => {
		expect(loadDisplay(null).value).toBe("blur");
	});
});

describe("isKnownHighlight", () => {
	it("подсветка слов из Words включена, пока галочку не сняли явно", () => {
		expect(isKnownHighlight(undefined)).toBe(true);
		expect(isKnownHighlight(true)).toBe(true);
		expect(isKnownHighlight(false)).toBe(false);
	});
});
