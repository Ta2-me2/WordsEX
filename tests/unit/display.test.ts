import { describe, expect, it, vi } from "vitest";
import {
	DEFAULT_DISPLAY,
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

	it("выбор сохраняется", async () => {
		const { store, data } = memory();
		const display = loadDisplay(store);
		await flush();
		display.value = "open";
		expect(data["words-ex:display"]).toBe("open");
	});

	it("мусор в хранилище — по умолчанию", async () => {
		const display = loadDisplay(memory({ "words-ex:display": 42 }).store);
		await flush();
		expect(display.value).toBe("blur");
	});

	it("выбор до прочтения сохранённого главнее", async () => {
		const { store, data } = memory({ "words-ex:display": "hidden" });
		const display = loadDisplay(store);
		display.value = "open";
		await flush();
		expect(display.value).toBe("open");
		expect(data["words-ex:display"]).toBe("open");
	});

	it("без хранилища — по умолчанию", () => {
		expect(loadDisplay(null).value).toBe("blur");
	});
});
