import { describe, expect, it } from "vitest";
import { CLAUDE_INFO } from "../../src/adapters/translators/anthropic";
import { CHROME_INFO } from "../../src/adapters/translators/chrome";
import type { Cue } from "../../src/core/cues";
import { uiLang } from "../../src/core/i18n";
import {
	BATCH_SIZE,
	batchesOf,
	costText,
	cueUnits,
	cueWeight,
	type Display,
	estimateCost,
	fallbackLabel,
	headOf,
	missingCues,
	neighborsOf,
	type PackKind,
	queueOrder,
	type TranslationRecord,
	type TranslationView,
	translationKey,
	translationView,
	WORDS_PER_CUE,
} from "../../src/core/translation";

// Здесь проверяются русские надписи; английские — в i18n.test.ts.
uiLang.value = "ru";

const cue = (id: string): Cue => ({ id, startMs: 0, endMs: 1, text: id });

describe("translationKey", () => {
	it("trackKey:provider:model:promptVersion (F4)", () => {
		expect(translationKey("youtube:abc:en.human", CHROME_INFO)).toBe(
			"youtube:abc:en.human:chrome:en-ru:1",
		);
	});

	it("headOf раскладывает ключ по полям", () => {
		expect(headOf("netflix:1:en.cc", CHROME_INFO)).toEqual({
			key: "netflix:1:en.cc:chrome:en-ru:1",
			trackKey: "netflix:1:en.cc",
			provider: "chrome",
			model: "en-ru",
			promptVersion: 1,
		});
	});
});

describe("ключ кэша Claude", () => {
	const track = "netflix:81946364:en.cc";
	it("провайдер, модель и версия промпта в ключе", () => {
		expect(translationKey(track, CLAUDE_INFO)).toBe(
			"netflix:81946364:en.cc:anthropic:claude-haiku-5-5:3",
		);
	});

	it("новая версия промпта — другой ключ, старый кэш не берётся", () => {
		expect(
			translationKey(track, {
				...CLAUDE_INFO,
				promptVersion: CLAUDE_INFO.promptVersion + 1,
			}),
		).not.toBe(translationKey(track, CLAUDE_INFO));
	});

	it("Chrome и Claude не делят кэш", () => {
		expect(translationKey(track, CHROME_INFO)).not.toBe(
			translationKey(track, CLAUDE_INFO),
		);
	});
});

describe("neighborsOf", () => {
	const all = Array.from({ length: 20 }, (_, i) => cue(String(i)));
	const ids = (cues: Cue[]) => cues.map((c) => c.id);

	it("по 5 с каждой стороны", () => {
		const { before, after } = neighborsOf(all, all.slice(8, 10));
		expect(ids(before)).toEqual(["3", "4", "5", "6", "7"]);
		expect(ids(after)).toEqual(["10", "11", "12", "13", "14"]);
	});

	it("у краёв дорожки — сколько есть", () => {
		expect(ids(neighborsOf(all, all.slice(0, 2)).before)).toEqual([]);
		expect(ids(neighborsOf(all, all.slice(17)).after)).toEqual([]);
		expect(ids(neighborsOf(all, all.slice(2, 4)).before)).toEqual(["0", "1"]);
	});

	it("по id, а не по объекту: в фоне фразы — копии", () => {
		const copy = structuredClone(all.slice(5, 6));
		expect(ids(neighborsOf(all, copy).before)).toHaveLength(5);
	});

	it("пачки нет в дорожке — без соседей", () => {
		expect(neighborsOf(all, [cue("x")])).toEqual({ before: [], after: [] });
	});
});

describe("missingCues", () => {
	const cues = ["0", "1", "2"].map(cue);

	it("нет записи — переводить все", () => {
		expect(missingCues(cues, null)).toEqual(cues);
	});

	it("переведённые выпадают", () => {
		const record: TranslationRecord = {
			...headOf("t", CHROME_INFO),
			byCue: { "1": { ru: "раз", idioms: [] } },
			batches: [],
		};
		expect(missingCues(cues, record).map((c) => c.id)).toEqual(["0", "2"]);
	});

	it("запасной из-за лимита или сети — переводить заново; отказ и невалидный ответ — нет", () => {
		const cues4 = ["0", "1", "2", "3"].map(cue);
		const record: TranslationRecord = {
			...headOf("t", CHROME_INFO),
			byCue: {
				"0": { ru: "лимит", idioms: [], fallback: "limit" },
				"1": { ru: "сеть", idioms: [], fallback: "network" },
				"2": { ru: "отказ", idioms: [], fallback: "refusal" },
				"3": { ru: "мусор", idioms: [], fallback: "invalid" },
			},
			batches: [],
		};
		expect(missingCues(cues4, record).map((c) => c.id)).toEqual(["0", "1"]);
	});
});

describe("batchesOf", () => {
	it("по 50, последняя неполная", () => {
		const items = Array.from({ length: 120 }, (_, i) => i);
		expect(batchesOf(items).map((b) => b.length)).toEqual([50, 50, 20]);
		expect(batchesOf(items)[1]?.[0]).toBe(50);
	});

	it("ровно на границе — без пустой пачки", () => {
		expect(batchesOf([1, 2, 3, 4], 2)).toEqual([
			[1, 2],
			[3, 4],
		]);
	});

	it("пусто — нет пачек", () => {
		expect(batchesOf([])).toEqual([]);
	});

	it("по весу: пачка закрывается, набрав вес, и не режет элемент", () => {
		expect(batchesOf([3, 1, 2, 4, 1], 4, (n) => n)).toEqual([
			[3, 1],
			[2, 4],
			[1],
		]);
	});
});

describe("вес фраз автосубтитров", () => {
	const asr = (from: number, to: number): Cue => ({
		id: `${from}-${to}`,
		startMs: from * 300,
		endMs: to * 300 + 300,
		text: "",
	});

	it("реплика от людей весит 1, фраза ASR — по словам", () => {
		expect(cueWeight({ ...asr(0, 0), id: "7" })).toBe(1);
		expect(cueWeight(asr(0, 11))).toBe(12 / WORDS_PER_CUE);
	});

	it("пачки ASR — по ~300 слов и только по границам фраз", () => {
		// 40 фраз по 12 слов = 480 слов: 25 фраз (300 слов) и 15.
		const cues = Array.from({ length: 40 }, (_, i) => asr(i * 12, i * 12 + 11));
		const batches = batchesOf(cues, BATCH_SIZE, cueWeight);
		expect(batches.map((b) => b.length)).toEqual([25, 15]);
		expect(batches.flat()).toEqual(cues);
	});

	it("цена — по весу: 120 слов как 20 реплик", () => {
		expect(cueUnits([asr(0, 59), asr(60, 119)])).toBe(20);
		expect(cueUnits([{ ...asr(0, 0), id: "1" }])).toBe(1);
	});
});

describe("queueOrder", () => {
	// 6 пачек по 10 с: [0, 9900], [10000, 19900], …
	const spans = Array.from({ length: 6 }, (_, i) => ({
		startMs: i * 10_000,
		endMs: i * 10_000 + 9900,
	}));

	it("с пачки текущего момента вперёд, потом назад", () => {
		expect(queueOrder(spans, 25_000)).toEqual([2, 3, 4, 5, 1, 0]);
	});

	it("в начале — по порядку", () => {
		expect(queueOrder(spans, 0)).toEqual([0, 1, 2, 3, 4, 5]);
	});

	it("после конца — с последней назад", () => {
		expect(queueOrder(spans, 90_000)).toEqual([5, 4, 3, 2, 1, 0]);
	});

	it("между пачками — со следующей", () => {
		expect(queueOrder(spans, 29_950)[0]).toBe(3);
	});

	it("пусто — пусто", () => {
		expect(queueOrder([], 5000)).toEqual([]);
	});
});

describe("оценка цены", () => {
	it("374 реплики Claude — около $0,012, как на живом прогоне 7b", () => {
		const { tokens, usd } = estimateCost(374, CLAUDE_INFO.price);
		expect(tokens).toBeGreaterThan(30_000);
		expect(tokens).toBeLessThan(45_000);
		expect(usd).toBeGreaterThan(0.012 * 0.7);
		expect(usd).toBeLessThan(0.012 * 1.3);
	});

	it("без цены (Chrome, Custom API) — без долларов: цену расширение не знает (27i)", () => {
		const estimate = estimateCost(400, CHROME_INFO.price);
		expect(estimate.usd).toBeUndefined();
		expect(estimate.tokens).toBe(40_000);
		expect(costText(estimate)).toBe("≈ 40 тыс. токенов");
	});

	it("текст вопроса: тысячи токенов и доллары с запятой", () => {
		expect(costText({ tokens: 37_400, usd: 0.0234 })).toBe(
			"≈ 37 тыс. токенов, ≈ $0,02",
		);
		expect(costText({ tokens: 300, usd: 0.0001 })).toBe(
			"≈ 1 тыс. токенов, < $0,01",
		);
	});
});

describe("translationView", () => {
	type Row = [
		string,
		"hear" | "always",
		Display,
		boolean,
		string | undefined,
		PackKind,
		TranslationView | null,
	];
	const ru = "Привет.";
	const rows: Row[] = [
		// «На слух»: только по ↑, способ не важен.
		["слух, без ↑", "hear", "open", false, ru, "ready", null],
		[
			"слух, ↑",
			"hear",
			"hidden",
			true,
			ru,
			"ready",
			{ text: ru, look: "open" },
		],
		[
			"слух, ↑, размыт",
			"hear",
			"blur",
			true,
			ru,
			"ready",
			{ text: ru, look: "open" },
		],
		// «Всегда»: по способу.
		[
			"всегда, открыт",
			"always",
			"open",
			false,
			ru,
			"ready",
			{ text: ru, look: "open" },
		],
		[
			"всегда, размыт",
			"always",
			"blur",
			false,
			ru,
			"ready",
			{ text: ru, look: "blur" },
		],
		[
			"всегда, размыт, ↑",
			"always",
			"blur",
			true,
			ru,
			"ready",
			{ text: ru, look: "open" },
		],
		["всегда, скрыт", "always", "hidden", false, ru, "ready", null],
		[
			"всегда, скрыт, ↑",
			"always",
			"hidden",
			true,
			ru,
			"ready",
			{ text: ru, look: "open" },
		],
		// Перевода нет: пояснение — только по ↑.
		["нет перевода, без ↑", "always", "open", false, undefined, "ready", null],
		[
			"готовится",
			"hear",
			"blur",
			true,
			undefined,
			"ready",
			{ text: "Переводим…", look: "note" },
		],
		[
			"пакет качается",
			"always",
			"open",
			true,
			undefined,
			"downloading",
			{ text: "Переводим…", look: "note" },
		],
		[
			"нужен пакет",
			"hear",
			"blur",
			true,
			undefined,
			"needs-download",
			{
				text: "Нужен языковой пакет — нажмите кнопку Words EX в плеере",
				look: "note",
			},
		],
		[
			"недоступен",
			"hear",
			"blur",
			true,
			undefined,
			"unavailable",
			{ text: "Перевод недоступен в этом браузере", look: "note" },
		],
		[
			"Claude без ключа",
			"hear",
			"blur",
			true,
			undefined,
			"needs-key",
			{
				text: "Перевод: нужен ключ Anthropic в настройках",
				look: "note",
			},
		],
		[
			"ключ отвергнут",
			"always",
			"open",
			true,
			undefined,
			"bad-key",
			{
				text: "Перевод: ключ Anthropic не подошёл",
				look: "note",
			},
		],
		[
			"ждёт ответа о платном переводе",
			"hear",
			"blur",
			true,
			undefined,
			"confirm",
			{ text: "Ответьте на вопрос Words EX о переводе", look: "note" },
		],
		[
			"Claude без ключа, без ↑",
			"always",
			"open",
			false,
			undefined,
			"needs-key",
			null,
		],
	];
	it.each(rows)("%s", (_name, mode, display, reveal, text, pack, expected) => {
		expect(
			translationView({
				mode,
				display,
				reveal,
				ru: text,
				pack,
				vendor: "Anthropic",
			}),
		).toEqual(expected);
	});

	it("ключ — того провайдера, что выбран; без имени — «провайдера»", () => {
		const note = (vendor?: string) =>
			translationView({
				mode: "hear",
				display: "blur",
				reveal: true,
				ru: undefined,
				pack: "needs-key",
				vendor,
			})?.text;
		expect(note("Gemini")).toBe("Перевод: нужен ключ Gemini в настройках");
		expect(note()).toBe("Перевод: нужен ключ провайдера в настройках");
	});

	it("проход закончен, а перевода фразы нет — так и сказано, без полосы (этап 32)", () => {
		const view = (settled: boolean, pack: "ready" | "needs-key" = "ready") =>
			translationView({
				mode: "hear",
				display: "blur",
				reveal: true,
				ru: undefined,
				pack,
				progress: 0.9,
				settled,
			});
		expect(view(true)).toEqual({
			text: "Эта фраза осталась без перевода",
			look: "note",
		});
		expect(view(false)?.text).toBe("Переводим…");
		// Причина важнее: ключа нет — просим ключ.
		expect(view(true, "needs-key")?.text).toContain("нужен ключ");
	});

	it("пояснения — на языке интерфейса (этап 32)", () => {
		uiLang.value = "en";
		try {
			const note = (pack: PackKind) =>
				translationView({
					mode: "hear",
					display: "blur",
					reveal: true,
					ru: undefined,
					pack,
					vendor: "Gemini",
				})?.text;
			expect(note("ready")).toBe("Translating…");
			expect(note("needs-key")).toBe(
				"Translation: Gemini key needed in Settings",
			);
			expect(note("needs-download")).toBe(
				"Language pack needed — press the Words EX button in the player",
			);
		} finally {
			uiLang.value = "ru";
		}
	});

	it("перевод готовится — доля серии для полосы; у других пояснений её нет", () => {
		const view = (
			pack: Parameters<typeof translationView>[0]["pack"],
			progress?: number,
		) =>
			translationView({
				mode: "hear",
				display: "blur",
				reveal: true,
				ru: undefined,
				pack,
				progress,
			});
		expect(view("ready", 0.42)).toEqual({
			text: "Переводим…",
			look: "note",
			progress: 0.42,
		});
		expect(view("ready", 1.3)?.progress).toBe(1);
		expect(view("ready")?.progress).toBeUndefined();
		expect(view("needs-download", 0.5)?.progress).toBeUndefined();
	});

	it("запасной перевод — с подписью причины; скрытый — без неё", () => {
		const view = (
			over: Partial<Parameters<typeof translationView>[0]>,
		): TranslationView | null =>
			translationView({
				mode: "always",
				display: "blur",
				reveal: false,
				ru: "привет",
				pack: "ready",
				fallback: "network",
				cloud: "Claude",
				...over,
			});
		expect(view({})).toEqual({
			text: "привет",
			look: "blur",
			source:
				"Бесплатный перевод Chrome: не было сети. Claude переведёт заново при следующем открытии серии.",
		});
		expect(view({ mode: "hear", reveal: true })).toEqual({
			text: "привет",
			look: "open",
			source:
				"Бесплатный перевод Chrome: не было сети. Claude переведёт заново при следующем открытии серии.",
		});
		expect(view({ mode: "hear" })).toBeNull();
		expect(view({ fallback: undefined })).toEqual({
			text: "привет",
			look: "blur",
		});
		expect(
			(["limit", "refusal", "invalid"] as const).map((r) =>
				fallbackLabel(r, "Claude"),
			),
		).toEqual([
			"Бесплатный перевод Chrome: Claude упёрся в лимит запросов. Claude переведёт заново при следующем открытии серии.",
			"Бесплатный перевод Chrome: Claude отказался переводить эту фразу.",
			"Бесплатный перевод Chrome: Claude ответил с ошибкой на эту фразу.",
		]);
		expect(fallbackLabel("limit", "Gemini")).toBe(
			"Бесплатный перевод Chrome: Gemini упёрся в лимит запросов. Gemini переведёт заново при следующем открытии серии.",
		);
		expect(fallbackLabel("refusal")).toBe(
			"Бесплатный перевод Chrome: облачный переводчик отказался переводить эту фразу.",
		);
	});
});

describe("missingCues у автосубтитров (этап 11b)", () => {
	const asrCue = (from: number, to: number): Cue => ({
		id: `${from}-${to}`,
		startMs: from * 300,
		endMs: to * 300 + 300,
		text: "",
	});
	const heuristic = [asrCue(0, 4), asrCue(5, 9), asrCue(10, 14)];
	const record = (byCue: TranslationRecord["byCue"]): TranslationRecord => ({
		key: "k",
		trackKey: "t",
		provider: "anthropic",
		model: "m",
		promptVersion: 1,
		byCue,
		batches: [],
	});

	it("фразы, которые заменила нарезка LLM, переведены", () => {
		const r = record({
			"0-6": { ru: "а", idioms: [], en: "A." },
			"7-9": { ru: "б", idioms: [], en: "B." },
		});
		expect(missingCues(heuristic, r).map((c) => c.id)).toEqual(["10-14"]);
	});

	it("старая запасная строка под нарезкой LLM больше не переводится", () => {
		const r = record({
			"0-4": { ru: "з", idioms: [], fallback: "network" },
			"0-4x": { ru: "", idioms: [] },
			"0-1": { ru: "а", idioms: [], en: "A." },
			"2-4": { ru: "б", idioms: [], en: "B." },
			"5-9": { ru: "в", idioms: [], fallback: "limit" },
		});
		expect(missingCues(heuristic, r).map((c) => c.id)).toEqual([
			"5-9",
			"10-14",
		]);
	});
});
