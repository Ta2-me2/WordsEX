// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkGeminiKey } from "../../src/adapters/gemini-key";
import { textIn, UI_LANGS, uiLang } from "../../src/core/i18n";
import { keyOf } from "../../src/core/keys";
import { pickMyLang } from "../../src/core/my-lang";
import {
	AI_CUE,
	AI_WORD,
	CUES,
	DRAG_WORDS,
	FILM_MS,
	LOOP_MS,
	meaningsIn,
	SAVE_WORD,
	WORDS_CUE,
	wordIn,
} from "../../src/entrypoints/welcome/lines";
import { placeHint } from "../../src/entrypoints/welcome/place";
import { createDemoPlayer } from "../../src/entrypoints/welcome/player";

afterEach(() => {
	uiLang.value = "en";
});

describe("язык новой установки", () => {
	it("язык Chrome, если он не английский", () => {
		expect(pickMyLang("ru", ["en-US"])).toBe("ru");
		expect(pickMyLang("pt-BR", [])).toBe("pt");
		expect(pickMyLang("zh-TW", [])).toBe("zh");
	});
	it("Chrome на английском — первый другой язык человека", () => {
		expect(pickMyLang("en-US", ["en-US", "en", "uk-UA", "ru"])).toBe("uk");
	});
	it("языка нет в списке — следующий, иначе английский", () => {
		expect(pickMyLang("is", ["is", "da"])).toBe("da");
		expect(pickMyLang("en-GB", ["en"])).toBe("en");
		expect(pickMyLang(undefined, [])).toBe("en");
	});
});

describe("проверка ключа Gemini", () => {
	const answer = (status: number) =>
		vi.fn(
			async () => new Response("{}", { status }),
		) as unknown as typeof fetch;
	it.each([
		[200, "ok"],
		[429, "ok"],
		[400, "bad"],
		[403, "bad"],
		[503, "offline"],
	] as const)("%i → %s", async (status, result) => {
		expect(await checkGeminiKey("key", answer(status))).toBe(result);
	});
	it("нет сети — о ключе ничего не известно", async () => {
		const request = vi.fn().mockRejectedValue(new TypeError("offline"));
		expect(await checkGeminiKey("key", request)).toBe("offline");
	});
	it("не ключ — запрос не уходит; ключ — в заголовке, не в адресе", async () => {
		const request = answer(200);
		expect(await checkGeminiKey("мой ключ", request)).toBe("bad");
		expect(request).not.toHaveBeenCalled();
		await checkGeminiKey("secret", request);
		const [url, init] = vi.mocked(request).mock.calls[0] ?? [];
		expect(String(url)).not.toContain("secret");
		expect(init?.headers).toEqual({ "x-goog-api-key": "secret" });
	});
});

describe("учебный ролик", () => {
	it("перевод фраз есть на каждом языке и не зависит от языка интерфейса", () => {
		uiLang.value = "ru";
		for (const lang of UI_LANGS) {
			const meanings = [...meaningsIn(textIn(lang)).values()];
			expect(new Set(meanings).size, lang).toBe(CUES.length);
			expect(meanings.every(Boolean), lang).toBe(true);
		}
		expect(meaningsIn(textIn("de")).get("welcome-1")).toBe(
			"Die Straße war völlig leer.",
		);
	});
	it("у каждого слова ролика есть значение, артикль — нет", () => {
		const say = textIn("ru");
		for (const { text } of CUES)
			for (const word of text.match(/[a-z]+/gi) ?? [])
				if (word.toLowerCase() !== "the")
					expect(wordIn(say, word), word).toBeTruthy();
	});
	it("номера слов в заданиях указывают на нужные слова", () => {
		const words = (cue: number) => CUES[cue]?.text.match(/[a-z]+/gi) ?? [];
		expect(words(WORDS_CUE)[SAVE_WORD]).toBe("lake");
		expect(DRAG_WORDS.map((i) => words(WORDS_CUE)[i]).join(" ")).toBe(
			"pulled over",
		);
		expect(words(AI_CUE)[AI_WORD]).toBe("worth");
	});
});

describe("плеер знакомства", () => {
	const setup = () => {
		let next: ((now: number) => void) | undefined;
		let now = 0;
		const player = createDemoPlayer(FILM_MS, LOOP_MS, (cb) => {
			next = cb;
		});
		const seen: number[] = [];
		player.onFrame((ms) => seen.push(ms));
		const run = (ms: number) => {
			for (const end = now + ms; now < end; ) {
				now += 50;
				next?.(now);
			}
		};
		return { player, seen, run, frame: (at: number) => next?.(at) };
	};
	it("идёт, стоит на паузе, с конца возвращается не в самое начало", () => {
		const { player, run } = setup();
		run(1050);
		expect(player.currentMs()).toBe(1000);
		player.pause();
		run(500);
		expect(player.currentMs()).toBe(1000);
		const external = vi.fn();
		player.onExternal(external);
		player.jump(FILM_MS - 100);
		expect(external).toHaveBeenCalledTimes(1);
		player.play();
		run(100);
		expect(player.currentMs()).toBe(LOOP_MS);
		expect(external).toHaveBeenCalledTimes(2);
	});
	it("после паузы страницы не прыгает", () => {
		const { player, frame } = setup();
		frame(0);
		frame(60_000);
		expect(player.currentMs()).toBeLessThanOrEqual(100);
	});
});

describe("место подсказки", () => {
	const view = { width: 1200, height: 700 };
	const hint = { width: 400, height: 80 };
	const cue = { left: 400, right: 800, top: 540, bottom: 620 };
	const base = { view, hint, head: 150, target: null, cue, pop: null };
	it("над субтитрами, луч — от подсказки к цели", () => {
		const target = { left: 580, right: 620, top: 545, bottom: 575 };
		const spot = placeHint({ ...base, panel: null, target });
		expect(spot.x).toBe(400);
		expect(spot.y + hint.height).toBeLessThan(cue.top);
		expect(spot.beam?.y).toBeGreaterThan(spot.y + hint.height);
	});
	it("сверху тесно — под субтитрами; у края окна не вылезает", () => {
		const high = { left: 900, right: 1190, top: 200, bottom: 260 };
		const target = { left: 1150, right: 1190, top: 205, bottom: 235 };
		const spot = placeHint({ ...base, panel: null, cue: high, target });
		expect(spot.y).toBeGreaterThan(high.bottom);
		expect(spot.x + hint.width).toBeLessThanOrEqual(view.width);
	});
	it("окошко ответа — сбоку от него; угол — у значков расширений", () => {
		const panel = { left: 400, right: 720, top: 300, bottom: 520 };
		expect(placeHint({ ...base, panel }).x).toBeGreaterThan(panel.right);
		const corner = { ...base, panel: null, place: "corner" as const };
		expect(placeHint(corner).x).toBe(784);
		expect(placeHint({ ...corner, mirrored: true }).x).toBe(16);
	});
});

describe("клавиша по событию", () => {
	const key = (init: KeyboardEventInit) =>
		keyOf(new KeyboardEvent("keydown", init));
	it("E — по физической клавише, с ⌘ — не наша", () => {
		expect(key({ code: "KeyE", key: "у" })).toBe("KeyE");
		expect(key({ code: "KeyE", key: "e", metaKey: true })).toBeNull();
		expect(key({ code: "KeyQ", key: "q" })).toBeNull();
	});
});
