import { describe, expect, it } from "vitest";
import {
	createPinStore,
	PINS_KEY,
	PINS_MAX,
	type Pin,
	pinKey,
	putPin,
} from "../../src/adapters/platforms/web/pins";

describe("pinKey", () => {
	it("длина неизвестна — привязки нет", () => {
		expect(pinKey("site.test", "https://site.test/e/1", 0)).toBeNull();
		expect(pinKey("site.test", "https://site.test/e/1", Number.NaN)).toBeNull();
	});

	it("сайт, адрес без #…, длина в целых секундах", () => {
		expect(pinKey("site.test", "https://site.test/e/1#player", 20_499)).toBe(
			"site.test|https://site.test/e/1|20",
		);
	});
});

describe("putPin", () => {
	it("пустая запись удаляется", () => {
		const all = { k: { pick: "h", at: 1 } };
		expect(putPin(all, "k", { offsetMs: 0 }, 2)).toEqual({});
		expect(all).toEqual({ k: { pick: "h", at: 1 } });
	});

	it("пустые поля не пишутся", () => {
		const got = putPin(
			{},
			"k",
			{
				pick: undefined,
				file: { hash: "f", name: "a.srt", cues: 3 },
				offsetMs: 0,
			},
			5,
		);
		expect(got).toEqual({
			k: { file: { hash: "f", name: "a.srt", cues: 3 }, at: 5 },
		});
		expect(Object.keys(got.k ?? {})).toEqual(["file", "at"]);
	});

	it("больше 300 — уходит самая старая", () => {
		const all: Record<string, Pin> = {};
		for (let i = 0; i < PINS_MAX; i++)
			all[`k${i}`] = { pick: "h", at: 100 + i };
		const got = putPin(all, "new", { offsetMs: 500 }, 1000);
		expect(Object.keys(got)).toHaveLength(PINS_MAX);
		expect(got.k0).toBeUndefined();
		expect(got.k1).toBeDefined();
		expect(got.new).toEqual({ offsetMs: 500, at: 1000 });
	});
});

describe("createPinStore", () => {
	it("set → get с `at` из часов; чужое значение в хранилище — пусто", async () => {
		const area: Record<string, unknown> = { [PINS_KEY]: "мусор" };
		const store = createPinStore(
			{
				get: async (key) => ({ [key]: area[key] }),
				set: async (values) => void Object.assign(area, values),
			},
			() => 42,
		);
		expect(await store.get("k")).toBeNull();
		await store.set("k", { pick: "h", offsetMs: 1500 });
		expect(await store.get("k")).toEqual({ pick: "h", offsetMs: 1500, at: 42 });
		await store.set("k", {});
		expect(await store.get("k")).toBeNull();
	});
});
