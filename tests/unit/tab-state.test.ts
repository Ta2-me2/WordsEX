import { describe, expect, it } from "vitest";
import { loadTabState } from "../../src/core/tab-state";

const store = (initial?: string) => {
	const data = new Map<string, string>();
	if (initial !== undefined) data.set("words-ex:tab", initial);
	return {
		data,
		getItem: (k: string) => data.get(k) ?? null,
		setItem: (k: string, v: string) => void data.set(k, v),
	};
};

describe("loadTabState", () => {
	it("по умолчанию — выключено, «на слух»", () => {
		const tab = loadTabState(store());
		expect(tab.enabled.value).toBe(false);
		expect(tab.mode.value).toBe("hear");
	});

	it("изменения сохраняются и читаются следующей загрузкой (смена видео, перезагрузка)", () => {
		const s = store();
		const tab = loadTabState(s);
		tab.enabled.value = true;
		tab.mode.value = "always";
		const again = loadTabState(s);
		expect(again.enabled.value).toBe(true);
		expect(again.mode.value).toBe("always");
	});

	it.each(["{", '"x"', '{"on":"yes","mode":"loud"}', "null"])(
		"мусор в хранилище (%s) — умолчания",
		(raw) => {
			const tab = loadTabState(store(raw));
			expect(tab.enabled.value).toBe(false);
			expect(tab.mode.value).toBe("hear");
		},
	);

	it("без хранилища и с бросающим хранилищем работает в памяти", () => {
		expect(loadTabState(null).enabled.value).toBe(false);
		const broken = {
			getItem: () => {
				throw new Error("denied");
			},
			setItem: () => {
				throw new Error("denied");
			},
		};
		const tab = loadTabState(broken);
		tab.enabled.value = true;
		expect(tab.enabled.value).toBe(true);
	});
});
