import { signal } from "@preact/signals";
import { describe, expect, it, vi } from "vitest";
import {
	netflixVideoId,
	youtubeUrlAt,
	youtubeVideoId,
} from "../../src/adapters/platforms/video-url";
import {
	createPowerState,
	type Power,
	type PowerStore,
} from "../../src/core/power-state";

// Этап 3c: кнопка — навсегда, для всех вкладок; E — только это видео.

function memoryStore(saved?: unknown) {
	let value = saved;
	let listener: (value: unknown) => void = () => {};
	const store: PowerStore = {
		load: async () => value,
		save: vi.fn(async (power: Power & { at: number }) => {
			value = power;
		}),
		onChange: (cb) => {
			listener = cb;
		},
	};
	// Другая вкладка сменила общее состояние.
	const external = (next: unknown) => {
		value = next;
		listener(next);
	};
	return { store, external, saved: () => value };
}

function session() {
	const data = new Map<string, string>();
	return {
		getItem: (k: string) => data.get(k) ?? null,
		setItem: (k: string, v: string) => void data.set(k, v),
		removeItem: (k: string) => void data.delete(k),
	};
}

const flush = () => new Promise((r) => setTimeout(r, 0));

async function setup(saved?: unknown, tab = session()) {
	const mem = memoryStore(saved);
	const videoId = signal<string | null>("v1");
	const power = createPowerState({ store: mem.store, session: tab, videoId });
	await flush();
	const state = () => ({
		on: power.enabled.value,
		mode: power.mode.value,
		temporary: power.temporary.value,
	});
	return { ...mem, power, videoId, state, tab };
}

describe("кнопка в плеере: цикл, навсегда", () => {
	it("выкл → «всегда» → «на слух» → выкл; каждое нажатие сохраняется для всех вкладок", async () => {
		const t = await setup();
		expect(t.state()).toEqual({ on: false, mode: "hear", temporary: false });
		t.power.cycle();
		expect(t.state()).toMatchObject({ on: true, mode: "always" });
		expect(t.saved()).toMatchObject({ on: true, mode: "always" });
		t.power.cycle();
		expect(t.state()).toMatchObject({ on: true, mode: "hear" });
		t.power.cycle();
		expect(t.state()).toMatchObject({ on: false, mode: "hear" });
		expect(t.saved()).toMatchObject({ on: false, mode: "hear" });
	});

	it("включённое навсегда — на другом видео тоже", async () => {
		const t = await setup({ on: true, mode: "hear" });
		t.videoId.value = "v2";
		expect(t.state()).toEqual({ on: true, mode: "hear", temporary: false });
	});

	it("сохранённое читается; мусор — выключено", async () => {
		expect((await setup({ on: true, mode: "always" })).state()).toMatchObject({
			on: true,
			mode: "always",
		});
		expect((await setup("мусор")).state()).toMatchObject({ on: false });
	});

	it("нажатие раньше, чем прочиталось сохранённое, — нажатие главнее", async () => {
		const mem = memoryStore({ on: false, mode: "hear" });
		const power = createPowerState({
			store: mem.store,
			session: session(),
			videoId: signal("v1"),
		});
		power.cycle();
		await flush();
		expect(power.enabled.value).toBe(true);
		expect(power.mode.value).toBe("always");
	});

	it("другая вкладка сменила состояние — эта подхватывает", async () => {
		const t = await setup();
		t.external({ on: true, mode: "always", at: Date.now() + 1000 });
		expect(t.state()).toMatchObject({ on: true, mode: "always" });
	});

	it("эхо своих записей не откатывает: два быстрых нажатия — остаётся второе", async () => {
		const t = await setup();
		t.power.cycle();
		const first = structuredClone(t.saved());
		t.power.cycle();
		const second = structuredClone(t.saved());
		// `storage.onChanged` приходит и в эту вкладку, по порядку, уже после второго нажатия.
		t.external(first);
		expect(t.state()).toMatchObject({ on: true, mode: "hear" });
		t.external(second);
		expect(t.state()).toMatchObject({ on: true, mode: "hear" });
	});
});

describe("E — только это видео", () => {
	it("на выключенном включает это видео в последнем режиме; следующее — выключено", async () => {
		const t = await setup({ on: false, mode: "always" });
		t.power.toggleVideo();
		expect(t.state()).toEqual({ on: true, mode: "always", temporary: true });
		expect(t.saved()).toMatchObject({ on: false, mode: "always" });
		t.videoId.value = "v2";
		expect(t.state()).toEqual({ on: false, mode: "always", temporary: false });
	});

	it("на включённом выключает только это видео", async () => {
		const t = await setup({ on: true, mode: "hear" });
		t.power.toggleVideo();
		expect(t.state()).toEqual({ on: false, mode: "hear", temporary: true });
		t.videoId.value = "v2";
		expect(t.state()).toMatchObject({ on: true });
	});

	it("второе E возвращает видео к общему состоянию", async () => {
		const t = await setup();
		t.power.toggleVideo();
		t.power.toggleVideo();
		expect(t.state()).toEqual({ on: false, mode: "hear", temporary: false });
	});

	it("открыли другое видео — временное снято, и на прежнем видео тоже", async () => {
		const t = await setup();
		t.power.toggleVideo();
		t.videoId.value = "v2";
		t.videoId.value = "v1";
		expect(t.state()).toEqual({ on: false, mode: "hear", temporary: false });
	});

	it("ушли со страницы видео (каталог) — временное держится до другого видео", async () => {
		const t = await setup();
		t.power.toggleVideo();
		t.videoId.value = null;
		t.videoId.value = "v1";
		expect(t.state()).toMatchObject({ on: true, temporary: true });
	});

	it("переживает перезагрузку вкладки на том же видео", async () => {
		const tab = session();
		const first = await setup(undefined, tab);
		first.power.toggleVideo();
		const again = await setup(undefined, tab);
		expect(again.state()).toEqual({ on: true, mode: "hear", temporary: true });
	});

	it("без видео на странице E ничего не делает", async () => {
		const t = await setup();
		t.videoId.value = null;
		t.power.toggleVideo();
		expect(t.state()).toMatchObject({ on: false, temporary: false });
	});
});

describe("кнопка на временно включённом видео", () => {
	it("цикл продолжается, и состояние становится постоянным", async () => {
		const t = await setup({ on: false, mode: "always" });
		t.power.toggleVideo();
		expect(t.state()).toMatchObject({
			on: true,
			mode: "always",
			temporary: true,
		});
		t.power.cycle();
		expect(t.state()).toEqual({ on: true, mode: "hear", temporary: false });
		expect(t.saved()).toMatchObject({ on: true, mode: "hear" });
		t.videoId.value = "v2";
		expect(t.state()).toMatchObject({ on: true, mode: "hear" });
	});
});

describe("крестик на вопросе о цене", () => {
	it("выключает только это видео", async () => {
		const t = await setup({ on: true, mode: "always" });
		t.power.offForVideo();
		expect(t.state()).toEqual({ on: false, mode: "always", temporary: true });
		expect(t.saved()).toMatchObject({ on: true, mode: "always" });
	});
});

describe("H — режим того, что действует", () => {
	it("навсегда включённое: режим сохраняется для всех", async () => {
		const t = await setup({ on: true, mode: "hear" });
		t.power.setMode("always");
		expect(t.saved()).toMatchObject({ on: true, mode: "always" });
	});

	it("временно включённое: режим видео меняется и запоминается для следующего E", async () => {
		const t = await setup({ on: false, mode: "hear" });
		t.power.toggleVideo();
		t.power.setMode("always");
		expect(t.state()).toEqual({ on: true, mode: "always", temporary: true });
		expect(t.saved()).toMatchObject({ on: false, mode: "always" });
		t.videoId.value = "v2";
		t.power.toggleVideo();
		expect(t.state()).toMatchObject({ on: true, mode: "always" });
	});
});

describe("touched — изменения кнопкой и клавишами", () => {
	it("растёт от нажатий, но не от чтения сохранённого и не от другой вкладки", async () => {
		const t = await setup({ on: true, mode: "hear" });
		expect(t.power.touched.value).toBe(0);
		t.external({ on: false, mode: "hear", at: Date.now() + 1000 });
		expect(t.power.touched.value).toBe(0);
		t.power.cycle();
		t.power.toggleVideo();
		t.power.setMode("hear");
		t.power.offForVideo();
		expect(t.power.touched.value).toBe(4);
	});
});

describe("id видео по адресу", () => {
	it("YouTube: /watch?v=…; главная и Shorts — нет видео", () => {
		expect(youtubeVideoId("https://www.youtube.com/watch?v=abc&t=5")).toBe(
			"abc",
		);
		expect(youtubeVideoId("https://www.youtube.com/")).toBeNull();
		expect(youtubeVideoId("https://www.youtube.com/shorts/x")).toBeNull();
	});

	it("Netflix: /watch/<id>; каталог — нет видео", () => {
		expect(
			netflixVideoId("https://www.netflix.com/watch/81946364?trackId=1"),
		).toBe("81946364");
		expect(netflixVideoId("https://www.netflix.com/browse")).toBeNull();
	});

	it("youtubeUrlAt: секунды округляются вниз, id кодируется", () => {
		expect(youtubeUrlAt("abc", 754_900)).toBe(
			"https://www.youtube.com/watch?v=abc&t=754s",
		);
		expect(youtubeUrlAt("a&b", 0)).toBe(
			"https://www.youtube.com/watch?v=a%26b&t=0s",
		);
	});
});
