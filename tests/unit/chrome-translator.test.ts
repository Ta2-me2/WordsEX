import { afterEach, describe, expect, it, vi } from "vitest";
import {
	chromeInfo,
	createChromePack,
} from "../../src/adapters/translators/chrome";
import type { Cue } from "../../src/core/cues";

type Options = {
	sourceLanguage: string;
	targetLanguage: string;
	monitor?: (m: {
		addEventListener(t: string, l: (e: { loaded: number }) => void): void;
	}) => void;
};

// Поддельный глобал Translator: перевод — строка в квадратных скобках.
function stubTranslator(availability = "available") {
	const translate = vi.fn(async (input: string) => `[${input}]`);
	const create = vi.fn(async (options: Options) => {
		options.monitor?.({
			addEventListener: (_type, listener) => {
				listener({ loaded: 0 });
				listener({ loaded: 1 });
			},
		});
		return { translate };
	});
	const api = {
		availability: vi.fn(async (_: Options) => availability),
		create,
	};
	vi.stubGlobal("Translator", api);
	return { api, translate, create };
}

afterEach(() => vi.unstubAllGlobals());

const EN_RU = { from: "en", to: "ru" } as const;
const DE_RU = { from: "de", to: "ru" } as const;
const DE_EN = { from: "de", to: "en" } as const;

const cue = (id: string, text: string): Cue => ({
	id,
	startMs: 0,
	endMs: 1,
	text,
});

describe("createChromePack", () => {
	it("нет глобала Translator — unavailable", async () => {
		expect(await createChromePack().availability(EN_RU)).toBe("unavailable");
	});

	it.each(["downloadable", "downloading", "available"])(
		"availability: %s, пара en→ru",
		async (state) => {
			const { api } = stubTranslator(state);
			expect(await createChromePack().availability(EN_RU)).toBe(state);
			expect(api.availability).toHaveBeenCalledWith({
				sourceLanguage: "en",
				targetLanguage: "ru",
			});
		},
	);

	it("availability бросает (Permissions-Policy) — unavailable", async () => {
		const { api } = stubTranslator();
		api.availability.mockRejectedValueOnce(new Error("NotAllowedError"));
		vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(await createChromePack().availability(EN_RU)).toBe("unavailable");
	});

	it("install: create зовётся синхронно, прогресс доходит", async () => {
		const { create } = stubTranslator("downloadable");
		const progress: number[] = [];
		const pending = createChromePack().install(EN_RU, (p) => progress.push(p));
		// До первого await: жест пользователя ещё действует.
		expect(create).toHaveBeenCalledTimes(1);
		await pending;
		expect(progress).toEqual([0, 1]);
	});

	it("translateBatch по строкам: диалог из двух строк остаётся двумя", async () => {
		const { translate } = stubTranslator();
		const translator = await createChromePack().open(EN_RU);
		const out = await translator.translateBatch([
			cue("0", "Hi."),
			cue("1", "Who's there?\nIt's me."),
		]);
		expect(out).toEqual({
			items: [
				{ id: "0", ru: "[Hi.]" },
				{ id: "1", ru: "[Who's there?]\n[It's me.]" },
			],
		});
		expect(translate).toHaveBeenCalledTimes(3);
		expect(translator.info).toMatchObject({
			provider: "chrome",
			kind: "local",
		});
	});

	it("один create на вкладку: open и install отдают тот же переводчик", async () => {
		const { create } = stubTranslator();
		const pack = createChromePack();
		const a = await pack.open(EN_RU);
		const b = await pack.open(EN_RU);
		const c = await pack.install(EN_RU, () => {});
		expect(a).toBe(b);
		expect(b).toBe(c);
		expect(create).toHaveBeenCalledTimes(1);
	});

	it("create упал (нет жеста) — следующий вызов пробует заново", async () => {
		const { create } = stubTranslator("downloadable");
		create.mockRejectedValueOnce(new Error("NotAllowedError"));
		const pack = createChromePack();
		await expect(pack.install(EN_RU, () => {})).rejects.toThrow(
			"NotAllowedError",
		);
		await expect(pack.install(EN_RU, () => {})).resolves.toBeDefined();
		expect(create).toHaveBeenCalledTimes(2);
	});

	// Я3: любая пара из языка дорожки и языка значений.
	it("пара уходит кодами Chrome: норвежский — no", async () => {
		const { api, create } = stubTranslator();
		const pack = createChromePack();
		await pack.availability({ from: "nb", to: "ru" });
		expect(api.availability).toHaveBeenCalledWith({
			sourceLanguage: "no",
			targetLanguage: "ru",
		});
		await pack.open({ from: "de", to: "nb" });
		expect(create.mock.calls[0]?.[0]).toMatchObject({
			sourceLanguage: "de",
			targetLanguage: "no",
		});
	});

	it("переводчик Chrome есть, а пару он не знает — unsupported", async () => {
		const { api } = stubTranslator("unavailable");
		expect(await createChromePack().availability(DE_RU)).toBe("unsupported");
		expect(api.availability).toHaveBeenCalledTimes(1);
	});

	it.each([
		["ka", "ru"],
		["de", "kk"],
		["kk", "en"],
	] as const)(
		"%s→%s — unsupported, availability не спрашиваем",
		async (from, to) => {
			const { api } = stubTranslator();
			expect(await createChromePack().availability({ from, to })).toBe(
				"unsupported",
			);
			expect(api.availability).not.toHaveBeenCalled();
		},
	);

	it("у каждой пары свой переводчик и свой ключ кэша; одна пара — один create", async () => {
		const { create } = stubTranslator();
		const pack = createChromePack();
		const deRu = await pack.open(DE_RU);
		const deEn = await pack.open(DE_EN);
		expect(await pack.open(DE_RU)).toBe(deRu);
		expect(deEn).not.toBe(deRu);
		expect(create).toHaveBeenCalledTimes(2);
		expect(deRu.info).toEqual(chromeInfo(DE_RU));
		expect(deRu.info.model).toBe("de-ru");
		expect(deEn.info.model).toBe("de-en");
	});

	it("en→ru — прежний ключ кэша", async () => {
		stubTranslator();
		const translator = await createChromePack().open(EN_RU);
		expect(translator.info).toEqual({
			provider: "chrome",
			model: "en-ru",
			promptVersion: 1,
			kind: "local",
		});
	});

	describe("downloadMb: остаток пакетов через английский", () => {
		// Доступность по паре кодов Chrome: скачанные — available.
		function stubPairs(available: string[]) {
			const { api } = stubTranslator();
			api.availability.mockImplementation(async (o: Options) =>
				available.includes(`${o.sourceLanguage}-${o.targetLanguage}`)
					? "available"
					: "downloadable",
			);
			return api;
		}

		it("пара с английским — один пакет", async () => {
			stubPairs([]);
			expect(await createChromePack().downloadMb?.(DE_EN)).toBe(80);
		});

		it("пара без английского — два пакета", async () => {
			stubPairs([]);
			expect(await createChromePack().downloadMb?.(DE_RU)).toBe(160);
		});

		it("en→ru уже скачан — для de→ru остаётся один", async () => {
			stubPairs(["en-ru"]);
			expect(await createChromePack().downloadMb?.(DE_RU)).toBe(80);
		});

		it("обе ноги скачаны — ничего", async () => {
			stubPairs(["de-en", "en-ru"]);
			expect(await createChromePack().downloadMb?.(DE_RU)).toBe(0);
		});

		// Я10a, Н8: Chrome назвал de→ru доступной, а de→en — «downloadable»; скачивание de→en заняло
		// полсекунды — пакет немецкого уже был. Язык из доступной пары вкладки — в счёт не идёт.
		it("Н8: язык уже был в доступной паре вкладки — его ногу не считаем", async () => {
			stubPairs(["de-ru"]);
			const pack = createChromePack();
			expect(await pack.downloadMb?.(DE_EN)).toBe(80);
			expect(await pack.availability(DE_RU)).toBe("available");
			expect(await pack.downloadMb?.(DE_EN)).toBe(0);
			expect(await pack.downloadMb?.({ from: "fr", to: "en" })).toBe(80);
		});
	});
});
