import { describe, expect, it } from "vitest";
import {
	createVideoLangStore,
	putVideoLang,
	VIDEO_LANGS_KEY,
	VIDEO_LANGS_MAX,
	type VideoLangs,
	videoLangsOf,
} from "../../src/adapters/platforms/video-langs";

describe("выбор языка видео (Я2a)", () => {
	it("мусор отбрасывается", () => {
		expect(videoLangsOf(undefined)).toEqual({});
		expect(videoLangsOf([])).toEqual({});
		expect(
			videoLangsOf({
				a: { lang: "de", at: 1 },
				b: { lang: "xx" },
				c: 5,
				d: { lang: "fr" },
			}),
		).toEqual({ a: { lang: "de", at: 1 }, d: { lang: "fr", at: 0 } });
	});

	it("«Авто» удаляет запись, исходный объект не меняется", () => {
		const all: VideoLangs = { k: { lang: "de", at: 1 } };
		expect(putVideoLang(all, "k", null, 2)).toEqual({});
		expect(all).toEqual({ k: { lang: "de", at: 1 } });
	});

	it("лишние — самые старые", () => {
		let all: VideoLangs = {};
		for (let i = 0; i <= VIDEO_LANGS_MAX; i++)
			all = putVideoLang(all, `v${i}`, "de", i);
		expect(Object.keys(all)).toHaveLength(VIDEO_LANGS_MAX);
		expect(all.v0).toBeUndefined();
		expect(all[`v${VIDEO_LANGS_MAX}`]).toEqual({
			lang: "de",
			at: VIDEO_LANGS_MAX,
		});
	});

	it("хранилище: записал — прочёл, «Авто» — null", async () => {
		const data: Record<string, unknown> = {};
		const store = createVideoLangStore(
			{
				get: async (key) => ({ [key]: data[key] }),
				set: async (values) => void Object.assign(data, values),
			},
			() => 7,
		);
		expect(await store.get("youtube:abc")).toBeNull();
		await store.set("youtube:abc", "de");
		expect(await store.get("youtube:abc")).toBe("de");
		expect(data[VIDEO_LANGS_KEY]).toEqual({
			"youtube:abc": { lang: "de", at: 7 },
		});
		await store.set("youtube:abc", null);
		expect(await store.get("youtube:abc")).toBeNull();
	});
});
