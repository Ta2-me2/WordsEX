import { describe, expect, it, vi } from "vitest";
import type { PackAnswer } from "../../src/adapters/platforms/web/messages";
import {
	createPackHost,
	createRelayPack,
	createWebPack,
	type SendPack,
} from "../../src/adapters/platforms/web/pack";
import type { Cue } from "../../src/core/cues";
import type { LangPair } from "../../src/core/languages";
import type {
	PackAvailability,
	Translator,
	TranslatorPack,
} from "../../src/core/ports";

const EN_RU = { from: "en", to: "ru" } as const;
const DE_RU = { from: "de", to: "ru" } as const;

const cue = (id: string, text: string): Cue => ({
	id,
	startMs: 0,
	endMs: 0,
	text,
});

const translator = (prefix = "ru"): Translator => ({
	info: { provider: "chrome", model: "en-ru", promptVersion: 1, kind: "local" },
	translateBatch: vi.fn(async (cues: readonly Cue[]) => ({
		items: cues.map((c) => ({ id: c.id, ru: `${prefix}: ${c.text}` })),
	})),
});

function fakePack(availability: PackAvailability, t = translator()) {
	return {
		availability: vi.fn(async () => availability),
		open: vi.fn(async () => t),
		install: vi.fn(
			async (_pair: LangPair, _onProgress: (loaded: number) => void) => t,
		),
		downloadMb: vi.fn(async () => 160),
	} satisfies TranslatorPack;
}

describe("createWebPack", () => {
	it("свой переводчик есть — им и переводим, верхнюю страницу не спрашиваем", async () => {
		const local = fakePack("available");
		const relay = fakePack("available");
		const pack = createWebPack({ local, relay, top: false });
		expect(await pack.availability(EN_RU)).toBe("available");
		await pack.open(EN_RU);
		expect(local.open).toHaveBeenCalled();
		expect(relay.availability).not.toHaveBeenCalled();
		expect(relay.open).not.toHaveBeenCalled();
	});

	it("своего нет, кадр чужой — переводчик верхней страницы", async () => {
		const local = fakePack("unavailable");
		const relay = fakePack("downloadable");
		const pack = createWebPack({ local, relay, top: false });
		expect(await pack.availability(EN_RU)).toBe("downloadable");
		await pack.open(EN_RU);
		expect(relay.open).toHaveBeenCalled();
		expect(local.open).not.toHaveBeenCalled();
	});

	it("своего нет, кадр — сама верхняя страница — просить некого", async () => {
		const local = fakePack("unavailable");
		const relay = fakePack("available");
		const pack = createWebPack({ local, relay, top: true });
		expect(await pack.availability(EN_RU)).toBe("unavailable");
		expect(relay.availability).not.toHaveBeenCalled();
	});

	it("скачивание у верхней страницы начинается синхронно, в обработчике клика", async () => {
		const local = fakePack("unavailable");
		const relay = fakePack("downloadable");
		const pack = createWebPack({ local, relay, top: false });
		await pack.availability(EN_RU);
		const installing = pack.install(EN_RU, () => {});
		expect(relay.install).toHaveBeenCalled();
		await installing;
	});
});

describe("createRelayPack", () => {
	it("верхняя страница не ответила — переводчика нет", async () => {
		const relay = createRelayPack(async () => undefined);
		expect(await relay.availability(EN_RU)).toBe("unavailable");
	});

	it("строки уходят по одной и собираются обратно в реплики", async () => {
		const send = vi.fn<SendPack>(async (call) =>
			call.call === "translate"
				? { ok: true, lines: (call.lines ?? []).map((l) => `ru ${l}`) }
				: { ok: true },
		);
		const t = await createRelayPack(send).open(EN_RU);
		const { items } = await t.translateBatch([
			cue("1", "Hi.\nWho?"),
			cue("2", "Me."),
		]);
		expect(send).toHaveBeenLastCalledWith({
			op: "pack",
			call: "translate",
			from: "en",
			to: "ru",
			lines: ["Hi.", "Who?", "Me."],
		});
		expect(items).toEqual([
			{ id: "1", ru: "ru Hi.\nru Who?" },
			{ id: "2", ru: "ru Me." },
		]);
		expect(t.info).toMatchObject({ provider: "chrome", model: "en-ru" });
	});

	it("пара едет с каждым запросом, ключ кэша — пары (Я3)", async () => {
		const send = vi.fn<SendPack>(async (call) =>
			call.call === "translate"
				? { ok: true, lines: call.lines ?? [] }
				: call.call === "size"
					? { ok: true, mb: 80 }
					: { ok: true, availability: "available" },
		);
		const relay = createRelayPack(send);
		expect(await relay.availability(DE_RU)).toBe("available");
		expect(await relay.downloadMb?.(DE_RU)).toBe(80);
		const t = await relay.open(DE_RU);
		await t.translateBatch([cue("1", "Hallo.")]);
		expect(send.mock.calls.map(([c]) => [c.call, c.from, c.to])).toEqual([
			["availability", "de", "ru"],
			["size", "de", "ru"],
			["open", "de", "ru"],
			["translate", "de", "ru"],
		]);
		expect(t.info).toMatchObject({ provider: "chrome", model: "de-ru" });
	});

	it("строк вернулось не столько — ошибка", async () => {
		const send: SendPack = async (call) =>
			call.call === "translate" ? { ok: true, lines: ["one"] } : { ok: true };
		const t = await createRelayPack(send).open(EN_RU);
		await expect(
			t.translateBatch([cue("1", "a"), cue("2", "b")]),
		).rejects.toThrow();
	});

	it("пачку отменили, пока шёл ответ — ответ выбрасывается", async () => {
		const controller = new AbortController();
		const send: SendPack = async (call) => {
			if (call.call === "translate") controller.abort();
			return { ok: true, lines: call.lines ?? [] };
		};
		const t = await createRelayPack(send).open(EN_RU);
		await expect(
			t.translateBatch([cue("1", "a")], controller.signal),
		).rejects.toBeDefined();
	});

	it("open не удался — исключение с ошибкой верхней страницы", async () => {
		const relay = createRelayPack(async () => ({ ok: false, error: "нет" }));
		await expect(relay.open(EN_RU)).rejects.toThrow("нет");
	});

	it("ход скачивания доходит до runner, пока идёт install, и не после", async () => {
		let finish: (answer: PackAnswer) => void = () => {};
		const send = vi.fn<SendPack>(
			() =>
				new Promise<PackAnswer>((resolve) => {
					finish = resolve;
				}),
		);
		const relay = createRelayPack(send);
		const onProgress = vi.fn();
		const installing = relay.install(EN_RU, onProgress);
		expect(send).toHaveBeenCalledWith({
			op: "pack",
			call: "install",
			from: "en",
			to: "ru",
		});
		relay.progress(0.5);
		expect(onProgress).toHaveBeenCalledWith(0.5);
		finish({ ok: true });
		await installing;
		relay.progress(1);
		expect(onProgress).toHaveBeenCalledTimes(1);
	});
});

describe("createPackHost", () => {
	const req = (
		call: "availability" | "open" | "install" | "translate" | "size",
		over: { lines?: string[]; requester?: number } = {},
		pair: LangPair = EN_RU,
	) => ({
		channel: "words-ex:web" as const,
		op: "pack" as const,
		call,
		...pair,
		...over,
	});

	it("translate без open — открывает переводчик сам", async () => {
		const pack = fakePack("available");
		const host = createPackHost(pack, () => {});
		expect(
			await host.handle(req("translate", { lines: ["Hi.", "Me."] })),
		).toEqual({
			ok: true,
			lines: ["ru: Hi.", "ru: Me."],
		});
		expect(pack.open).toHaveBeenCalledTimes(1);
	});

	it("availability — ответ пакета", async () => {
		const host = createPackHost(fakePack("downloadable"), () => {});
		expect(await host.handle(req("availability"))).toEqual({
			ok: true,
			availability: "downloadable",
		});
	});

	it("install зовёт пакет сразу, ход скачивания — заказчику", async () => {
		const pack = fakePack("downloadable");
		pack.install.mockImplementation(async (_pair, onProgress) => {
			onProgress(0.5);
			return translator();
		});
		const sendProgress = vi.fn();
		const host = createPackHost(pack, sendProgress);
		const answer = host.handle(req("install", { requester: 7 }));
		expect(pack.install).toHaveBeenCalled();
		expect(await answer).toEqual({ ok: true });
		expect(sendProgress).toHaveBeenCalledWith(7, 0.5);
		await host.handle(req("translate", { lines: ["x"] }));
		expect(pack.open).not.toHaveBeenCalled();
	});

	it("open не удался — ошибка; следующий translate пробует снова", async () => {
		const pack = fakePack("available");
		pack.open.mockRejectedValueOnce(new Error("сбой"));
		const host = createPackHost(pack, () => {});
		expect(await host.handle(req("open"))).toMatchObject({ ok: false });
		expect(await host.handle(req("translate", { lines: ["x"] }))).toEqual({
			ok: true,
			lines: ["ru: x"],
		});
		expect(pack.open).toHaveBeenCalledTimes(2);
	});

	// Я3: у верхней страницы — свой переводчик на каждую пару.
	it("пара доходит до пакета; переводчики — по парам; размер — ответом size", async () => {
		const pack = fakePack("available");
		const host = createPackHost(pack, () => {});
		expect(await host.handle(req("availability", {}, DE_RU))).toEqual({
			ok: true,
			availability: "available",
		});
		expect(pack.availability).toHaveBeenCalledWith(DE_RU);
		await host.handle(req("translate", { lines: ["a"] }, DE_RU));
		await host.handle(req("translate", { lines: ["b"] }, DE_RU));
		await host.handle(req("translate", { lines: ["c"] }));
		expect(pack.open.mock.calls).toEqual([[DE_RU], [EN_RU]]);
		expect(await host.handle(req("size", {}, DE_RU))).toEqual({
			ok: true,
			mb: 160,
		});
	});
});
