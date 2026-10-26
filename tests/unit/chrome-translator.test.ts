import { afterEach, describe, expect, it, vi } from "vitest";
import { createChromePack } from "../../src/adapters/translators/chrome";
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

const cue = (id: string, text: string): Cue => ({
	id,
	startMs: 0,
	endMs: 1,
	text,
});

describe("createChromePack", () => {
	it("нет глобала Translator — unavailable", async () => {
		expect(await createChromePack().availability()).toBe("unavailable");
	});

	it.each(["unavailable", "downloadable", "downloading", "available"])(
		"availability: %s, пара en→ru",
		async (state) => {
			const { api } = stubTranslator(state);
			expect(await createChromePack().availability()).toBe(state);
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
		expect(await createChromePack().availability()).toBe("unavailable");
	});

	it("install: create зовётся синхронно, прогресс доходит", async () => {
		const { create } = stubTranslator("downloadable");
		const progress: number[] = [];
		const pending = createChromePack().install((p) => progress.push(p));
		// До первого await: жест пользователя ещё действует.
		expect(create).toHaveBeenCalledTimes(1);
		await pending;
		expect(progress).toEqual([0, 1]);
	});

	it("translateBatch по строкам: диалог из двух строк остаётся двумя", async () => {
		const { translate } = stubTranslator();
		const translator = await createChromePack().open();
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
		const a = await pack.open();
		const b = await pack.open();
		const c = await pack.install(() => {});
		expect(a).toBe(b);
		expect(b).toBe(c);
		expect(create).toHaveBeenCalledTimes(1);
	});

	it("create упал (нет жеста) — следующий вызов пробует заново", async () => {
		const { create } = stubTranslator("downloadable");
		create.mockRejectedValueOnce(new Error("NotAllowedError"));
		const pack = createChromePack();
		await expect(pack.install(() => {})).rejects.toThrow("NotAllowedError");
		await expect(pack.install(() => {})).resolves.toBeDefined();
		expect(create).toHaveBeenCalledTimes(2);
	});
});
