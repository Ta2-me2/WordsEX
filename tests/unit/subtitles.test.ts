import { describe, expect, it, vi } from "vitest";
import type { AsrWord } from "../../src/core/asr";
import type { Cue } from "../../src/core/cues";
import type { DictEntry } from "../../src/core/dictionary";
import { uiLang } from "../../src/core/i18n";
import {
	exportLangs,
	exportSubtitles,
	fileSuffix,
	freshTerms,
	markedTerms,
	mdEscape,
	pickSubtitleTrack,
	type SubtitleLine,
	type SubtitlesDraft,
	shiftLines,
	shiftTerms,
	srtTime,
	subtitleFiles,
	subtitleLines,
	toMarkdown,
	toSrt,
	toTermList,
	toText,
	translationLabel,
} from "../../src/core/subtitles";
import type { TranslationRecord } from "../../src/core/translation";
import type { TrackKind, TrackRecord, VideoMeta } from "../../src/core/video";

const line = (over: Partial<SubtitleLine> = {}): SubtitleLine => ({
	startMs: 1000,
	endMs: 3000,
	lines: [{ speaker: null, text: "Hello" }],
	ru: "",
	...over,
});

const youtube: VideoMeta = {
	platform: "youtube",
	videoId: "abc",
	title: "Title",
	channel: "Chan",
	durationMs: 10_000,
};
const netflix: VideoMeta = {
	platform: "netflix",
	videoId: "1",
	title: "Pilot",
	show: "Show",
	season: 1,
	episode: 2,
	durationMs: 10_000,
};

const track = (
	over: Partial<TrackRecord> & { kind?: TrackKind } = {},
): TrackRecord => ({
	key: "v:en.human",
	videoKey: "v",
	trackId: "en.human",
	lang: "en",
	kind: "human",
	cues: [{ id: "0", startMs: 0, endMs: 9000, text: "Hi" }],
	fetchedAt: 1,
	...over,
});

const record = (
	over: Partial<TranslationRecord> & {
		byCue?: TranslationRecord["byCue"];
	} = {},
): TranslationRecord => ({
	key: "k",
	trackKey: "v:en.human",
	provider: "anthropic",
	model: "m",
	promptVersion: 1,
	batches: [],
	byCue: {},
	...over,
});

describe("srtTime", () => {
	it("часы, минуты, секунды, миллисекунды", () => {
		expect(srtTime(0)).toBe("00:00:00,000");
		expect(srtTime(3_723_004)).toBe("01:02:03,004");
		expect(srtTime(1500.6)).toBe("00:00:01,501");
		expect(srtTime(-5)).toBe("00:00:00,000");
	});
});

describe("toSrt", () => {
	it("одноязычный: BOM, нумерация, тайминги, пустая строка между блоками", () => {
		const out = toSrt(
			[
				line(),
				line({
					startMs: 4000,
					endMs: 6000,
					lines: [{ speaker: null, text: "Bye" }],
				}),
			],
			false,
		);
		expect(out).toBe(
			"﻿1\n00:00:01,000 --> 00:00:03,000\nHello\n\n2\n00:00:04,000 --> 00:00:06,000\nBye\n\n",
		);
	});

	it("диалог — тире у каждой строки, пустых строк внутри нет", () => {
		const out = toSrt(
			[
				line({
					lines: [
						{ speaker: null, text: "Hi" },
						{ speaker: null, text: "  " },
						{ speaker: null, text: " Yo " },
					],
				}),
			],
			false,
		);
		expect(out).toBe("﻿1\n00:00:01,000 --> 00:00:03,000\n- Hi\n- Yo\n\n");
	});

	it("реплика без текста пропущена, нумерация без дыр", () => {
		const out = toSrt(
			[line({ lines: [{ speaker: null, text: " " }] }), line()],
			false,
		);
		expect(out.startsWith("﻿1\n")).toBe(true);
		expect(out).not.toContain("\n2\n");
	});

	it("конец не раньше начала", () => {
		expect(toSrt([line({ startMs: 1000, endMs: 500 })], false)).toContain(
			"00:00:01,000 --> 00:00:01,001",
		);
	});

	it("двуязычный: английский, затем русский; диалог ru — с тире; без ru — только английский", () => {
		const out = toSrt(
			[
				line({ ru: "Привет" }),
				line({ startMs: 4000, endMs: 6000, ru: "Раз\nДва" }),
				line({
					startMs: 7000,
					endMs: 8000,
					lines: [{ speaker: null, text: "Bye" }],
				}),
			],
			true,
		);
		expect(out).toBe(
			"﻿1\n00:00:01,000 --> 00:00:03,000\nHello\nПривет\n\n" +
				"2\n00:00:04,000 --> 00:00:06,000\nHello\n- Раз\n- Два\n\n" +
				"3\n00:00:07,000 --> 00:00:08,000\nBye\n\n",
		);
	});
});

describe("mdEscape", () => {
	it("спецсимволы строки и начала строки", () => {
		expect(mdEscape("*a* _b_ [c](d) <e>")).toBe(
			"\\*a\\* \\_b\\_ \\[c\\](d) \\<e\\>",
		);
		expect(mdEscape("# x")).toBe("\\# x");
		expect(mdEscape("> x")).toBe("\\> x");
		expect(mdEscape("- x")).toBe("\\- x");
		expect(mdEscape("1. x")).toBe("1\\. x");
	});

	it("обычный текст не тронут", () => {
		expect(mdEscape("Tyler ran away.")).toBe("Tyler ran away.");
	});
});

describe("toMarkdown", () => {
	it("YouTube: ссылка на момент, говорящий жирным, перевод курсивом", () => {
		const out = toMarkdown(
			youtube,
			[
				line({
					lines: [{ speaker: "Joey", text: "Tyler ran away." }],
					ru: "Тайлер сбежал.",
				}),
				line({
					startMs: 4000,
					endMs: 6000,
					lines: [{ speaker: null, text: "They run every day." }],
				}),
			],
			(ms) => `https://y/?t=${ms / 1000}s`,
		);
		expect(out).toBe(
			"# Chan › Title\n\n" +
				"**[0:01](https://y/?t=1s)**  \n**Joey:** Tyler ran away.  \n*Тайлер сбежал.*\n\n" +
				"**[0:04](https://y/?t=4s)**  \nThey run every day.\n",
		);
	});

	it("Netflix: тайм-код без ссылки, час", () => {
		const out = toMarkdown(netflix, [line({ startMs: 3_723_000 })]);
		expect(out).toBe("# Show · S01E02 · Pilot\n\n**1:02:03**  \nHello\n");
	});
});

describe("pickSubtitleTrack", () => {
	it("люди раньше CC и автосубтитров", () => {
		const picked = pickSubtitleTrack(
			[
				track({ key: "a", kind: "asr", trackId: "en.asr" }),
				track({ key: "c", kind: "cc", trackId: "en.cc" }),
				track({ key: "h" }),
			],
			10_000,
		);
		expect(picked?.key).toBe("h");
	});

	it("не английские и пустые отброшены; ничего — null", () => {
		expect(
			pickSubtitleTrack(
				[track({ lang: "ru" }), track({ key: "e", cues: [] })],
				10_000,
			),
		).toBeNull();
	});

	it("покрывающая видео раньше трейлерной", () => {
		const trailer = track({
			key: "t",
			cues: [{ id: "0", startMs: 0, endMs: 1000, text: "Hi" }],
		});
		const full = track({ key: "f", kind: "cc", trackId: "en.cc" });
		expect(pickSubtitleTrack([trailer, full], 10_000)?.key).toBe("f");
	});

	it("при равенстве — новее", () => {
		const picked = pickSubtitleTrack(
			[
				track({ key: "old", fetchedAt: 1 }),
				track({ key: "new", fetchedAt: 2 }),
			],
			10_000,
		);
		expect(picked?.key).toBe("new");
	});
});

describe("subtitleLines", () => {
	it("люди: SDH убраны, говорящие по строкам, перевод облачный, а не Chrome", () => {
		const cues: Cue[] = [
			{ id: "0", startMs: 0, endMs: 1000, text: "JOEY: Hi there" },
			{ id: "1", startMs: 1000, endMs: 2000, text: "(laughs)" },
			{ id: "2", startMs: 2000, endMs: 3000, text: "- A\n- B" },
		];
		const out = subtitleLines(track({ cues }), [
			record({
				key: "chrome",
				provider: "chrome",
				byCue: { "0": { ru: "из Chrome", idioms: [] } },
			}),
			record({ byCue: { "0": { ru: "Привет", idioms: [] } } }),
		]);
		expect(out).toHaveLength(2);
		expect(out[0]).toMatchObject({
			lines: [{ speaker: "JOEY", text: "Hi there" }],
			ru: "Привет",
		});
		expect(out[1]?.lines.map((l) => l.text)).toEqual(["A", "B"]);
		expect(out[1]?.ru).toBe("");
	});

	it("автосубтитры: фразы LLM с текстом и временем из слов", () => {
		const words: AsrWord[] = [
			{ text: "Hello", startMs: 100, endMs: 400 },
			{ text: "there", startMs: 400, endMs: 800 },
		];
		const t = track({
			kind: "asr",
			trackId: "en.asr",
			words,
			cues: [{ id: "0-1", startMs: 100, endMs: 800, text: "Hello there" }],
		});
		const out = subtitleLines(t, [
			record({
				byCue: { "0-1": { ru: "Привет", idioms: [], en: "Hello, there." } },
			}),
		]);
		expect(out).toEqual([
			{
				startMs: 100,
				endMs: 800,
				lines: [{ speaker: null, text: "Hello, there." }],
				ru: "Привет",
			},
		]);
	});

	it("японский ASR: невидимый разделитель слов в файл не идёт (Я9a)", () => {
		const t = track({
			kind: "asr",
			trackId: "ja.asr",
			cues: [
				{
					id: "0-2",
					startMs: 0,
					endMs: 900,
					text: "東京​に​行きました",
				},
			],
		});
		const out = subtitleLines(t, []);
		expect(out[0]?.lines).toEqual([
			{ speaker: null, text: "東京に行きました" },
		]);
		expect(toSrt(out, false)).not.toContain("​");
	});

	it("без записей — эвристика с пустым ru", () => {
		const out = subtitleLines(track(), []);
		expect(out).toHaveLength(1);
		expect(out[0]?.ru).toBe("");
	});
});

describe("subtitleFiles", () => {
	it("три файла с именем от fileBase", () => {
		const draft: SubtitlesDraft = {
			video: netflix,
			trackId: "en.human",
			lines: [line({ ru: "Привет" })],
			marked: [],
			fresh: [],
		};
		const files = subtitleFiles(draft);
		expect(files.map((f) => f.name)).toEqual([
			"Show S01E02.en.srt",
			"Show S01E02.en-ru.srt",
			"Show S01E02.md",
		]);
		const text = (i: number) =>
			new TextDecoder("utf-8", { ignoreBOM: true }).decode(files[i]?.bytes);
		expect(text(0)).toBe(toSrt(draft.lines, false));
		expect(text(1)).toBe(toSrt(draft.lines, true));
		expect(text(2)).toBe(toMarkdown(netflix, draft.lines));
	});
});

describe("exportSubtitles", () => {
	const draft: SubtitlesDraft = {
		video: youtube,
		trackId: "en.human",
		lines: [line({ ru: "Привет" }), line()],
		marked: [],
		fresh: [],
	};

	it("сохраняет три файла по порядку, считает переведённые, отдаёт видео в linkAt", async () => {
		const saved: string[] = [];
		const linkAt = vi.fn(() => "u");
		const out = await exportSubtitles(
			{
				store: { subtitlesDraft: async () => draft },
				save: async (file) => void saved.push(file.name),
				linkAt,
			},
			"v",
		);
		expect(saved).toEqual([
			"Chan Title.en.srt",
			"Chan Title.en-ru.srt",
			"Chan Title.md",
		]);
		expect(out).toMatchObject({ lines: 2, translated: 1 });
		expect(linkAt).toHaveBeenCalledWith(youtube, 1000);
	});

	it("нет видео или реплик — ошибка, ничего не сохранено", async () => {
		const save = vi.fn(async () => undefined);
		await expect(
			exportSubtitles(
				{ store: { subtitlesDraft: async () => null }, save },
				"v",
			),
		).rejects.toThrow("Видео не найдено");
		await expect(
			exportSubtitles(
				{
					store: {
						subtitlesDraft: async () => ({ ...draft, lines: [] }),
					},
					save,
				},
				"v",
			),
		).rejects.toThrow("this episode has no subtitles");
		expect(save).not.toHaveBeenCalled();
	});

	it("сбой сохранения прерывает остальные файлы", async () => {
		const save = vi.fn(async () => {
			throw new Error("диск полон");
		});
		await expect(
			exportSubtitles(
				{ store: { subtitlesDraft: async () => draft }, save },
				"v",
			),
		).rejects.toThrow("диск полон");
		expect(save).toHaveBeenCalledTimes(1);
	});
});

describe("toText", () => {
	const lines = [
		line({
			lines: [
				{ speaker: "A", text: "Hi" },
				{ speaker: "B", text: "Yo" },
			],
			ru: "Привет\nЙоу",
		}),
		line({ lines: [{ speaker: null, text: "Bye" }], ru: "" }),
	];

	it("оригинал: строка на строку диалога, без говорящих", () => {
		expect(toText(lines, "orig")).toBe("Hi\nYo\nBye\n");
	});

	it("перевод: реплики без перевода пропущены", () => {
		expect(toText(lines, "tr")).toBe("Привет\nЙоу\n");
	});

	it("оригинал + перевод: блоки через пустую строку", () => {
		expect(toText(lines, "both")).toBe("Hi\nYo\nПривет\nЙоу\n\nBye\n");
	});

	it("нечего — пустая строка", () => {
		expect(toText([], "orig")).toBe("");
		expect(toText([line()], "tr")).toBe("");
	});
});

describe("списки слов", () => {
	it("toTermList: слово — значение, без значения — само слово", () => {
		expect(
			toTermList([
				{ term: "run", meaning: "бежать", startMs: 0 },
				{ term: "Hi", meaning: " ", startMs: 0 },
			]),
		).toBe("run — бежать\nHi\n");
		expect(toTermList([])).toBe("");
	});

	it("freshTerms: по времени, дубли по написанию слиты", () => {
		expect(
			freshTerms([
				{ term: "gave up", meaning: "сдался", startMs: 7000 },
				{ term: "ran", meaning: "", startMs: 1000 },
				{ term: "Ran", meaning: "бежал", startMs: 3000 },
			]),
		).toEqual([
			{ term: "ran", meaning: "бежал", startMs: 1000 },
			{ term: "gave up", meaning: "сдался", startMs: 7000 },
		]);
	});

	it("markedTerms: по леммам словаря и выражения с разрывом, с первым появлением", () => {
		const lines = [
			line({
				startMs: 1000,
				lines: [{ speaker: null, text: "Tyler ran away." }],
			}),
			line({
				startMs: 4000,
				lines: [{ speaker: null, text: "Run, they pulled it off." }],
			}),
		];
		const entry = (lemma: string): DictEntry => ({
			lemma,
			pos: [],
			senses: [],
		});
		const found = { ran: [entry("run")], pulled: [entry("pull")] };
		expect(
			markedTerms(lines, found, [
				{ term: "pull off", meaning: "провернуть", lemmas: ["pull off"] },
				{ term: "run", meaning: "бежать", lemmas: ["run"] },
				{ term: "Run", meaning: "", lemmas: ["run"] },
				{ term: "fly", meaning: "лететь", lemmas: ["fly"] },
			]),
		).toEqual([
			{ term: "run", meaning: "бежать", startMs: 1000 },
			{ term: "pull off", meaning: "провернуть", startMs: 4000 },
		]);
	});
});

describe("виды файлов", () => {
	const draft: SubtitlesDraft = {
		video: netflix,
		trackId: "en.human",
		lines: [line({ ru: "Привет" })],
		marked: [{ term: "run", meaning: "бежать", startMs: 0 }],
		fresh: [],
	};

	it("имя у каждого вида своё", () => {
		const names = subtitleFiles(draft, [
			"txt-orig",
			"txt-tr",
			"txt-both",
			"words-all",
		]).map((f) => f.name);
		expect(names).toEqual([
			"Show S01E02.en.txt",
			"Show S01E02.ru.txt",
			"Show S01E02.en-ru.txt",
			"Show S01E02.words.txt",
		]);
	});

	it("пустой вид — ошибка с причиной", () => {
		expect(() => subtitleFiles(draft, ["words-new"])).toThrow(
			"no new words in this episode",
		);
		expect(() =>
			subtitleFiles({ ...draft, lines: [line()] }, ["txt-tr"]),
		).toThrow("this episode has no translation");
	});

	it("новые слова — и без субтитров", () => {
		const files = subtitleFiles(
			{
				...draft,
				lines: [],
				fresh: [{ term: "ran", meaning: "бежал", startMs: 0 }],
			},
			["words-new"],
		);
		expect(new TextDecoder().decode(files[0]?.bytes)).toBe("ran — бежал\n");
		expect(files[0]?.name).toBe("Show S01E02.new-words.txt");
	});
});

describe("сдвиг во время видео (Л6)", () => {
	const line = (startMs: number, endMs: number): SubtitleLine => ({
		startMs,
		endMs,
		lines: [{ speaker: null, text: "Hi." }],
		ru: "Привет.",
	});

	it("0 — тот же массив", () => {
		const lines = [line(1000, 2000)];
		expect(shiftLines(lines, 0)).toBe(lines);
		const terms = [{ term: "run", meaning: "", startMs: 1000 }];
		expect(shiftTerms(terms, 0)).toBe(terms);
	});

	it("+1000: обе границы позже, текст как был", () => {
		expect(shiftLines([line(1000, 2000)], 1000)).toEqual([line(2000, 3000)]);
	});

	it("раньше начала видео — с нуля, конец не раньше начала", () => {
		const [shifted] = shiftLines([line(1000, 1500)], -2000);
		expect(shifted?.startMs).toBe(0);
		expect(shifted?.endMs).toBeGreaterThanOrEqual(0);
		expect(shiftLines([line(1000, 3000)], -2000)[0]).toMatchObject({
			startMs: 0,
			endMs: 1000,
		});
	});

	it("слова: где встретилось — во времени видео", () => {
		expect(
			shiftTerms([{ term: "run", meaning: "бежать", startMs: 1000 }], 500),
		).toEqual([{ term: "run", meaning: "бежать", startMs: 1500 }]);
		expect(
			shiftTerms([{ term: "run", meaning: "", startMs: 300 }], -500)[0]
				?.startMs,
		).toBe(0);
	});
});

// Я8b: экспорт на языке видео.
describe("язык дорожки экспорта (Я8b)", () => {
	const de = (over: Partial<TrackRecord> = {}) =>
		track({ key: "v:de.human", trackId: "de.human", lang: "de", ...over });

	it("порядок: показанная, выбранная, изучаемые от свежей дорожки, английский", () => {
		const tracks = [
			{ lang: "es", fetchedAt: 5 },
			{ lang: "de-DE", fetchedAt: 9 },
			{ lang: "fr", fetchedAt: 7 },
			{ lang: "en", fetchedAt: 1 },
		];
		expect(exportLangs(tracks, { learnings: ["en", "de", "es"] })).toEqual([
			"de",
			"es",
			"en",
		]);
		expect(
			exportLangs(tracks, {
				shown: "fr",
				chosen: "es",
				learnings: ["en", "de", "es"],
			}),
		).toEqual(["fr", "es", "de", "en"]);
		expect(exportLangs(tracks)).toEqual(["en"]);
	});

	it("берёт первый язык, у которого есть дорожка; внутри — прежний порядок", () => {
		const tracks = [
			track(),
			de({ key: "v:de.asr", kind: "asr", trackId: "de.asr" }),
			de(),
		];
		expect(pickSubtitleTrack(tracks, 10_000, ["de", "en"])?.key).toBe(
			"v:de.human",
		);
		expect(pickSubtitleTrack(tracks, 10_000, ["ja", "en"])?.key).toBe(
			"v:en.human",
		);
		// По умолчанию — английская, как до Я8b.
		expect(pickSubtitleTrack(tracks, 10_000)?.key).toBe("v:en.human");
		expect(pickSubtitleTrack([de()], 10_000)).toBeNull();
		// Код площадки с регионом — тот же язык.
		expect(
			pickSubtitleTrack([de({ lang: "de-DE" })], 10_000, ["de"])?.key,
		).toBe("v:de.human");
	});

	it("суффиксы по паре: оригинал — язык дорожки, совпали языки — simple", () => {
		expect(fileSuffix("srt-orig", "ru", "de")).toBe("de.srt");
		expect(fileSuffix("srt-both", "ru", "de")).toBe("de-ru.srt");
		expect(fileSuffix("txt-tr", "ru", "de")).toBe("ru.txt");
		expect(fileSuffix("txt-both", "en", "de")).toBe("de-en.txt");
		expect(fileSuffix("srt-both", "de", "de")).toBe("de-simple.srt");
		expect(fileSuffix("txt-tr", "de", "de")).toBe("simple.txt");
		// Английский — как раньше.
		expect(fileSuffix("srt-orig")).toBe("en.srt");
		expect(fileSuffix("srt-both")).toBe("en-ru.srt");
		expect(fileSuffix("srt-both", "en")).toBe("en-simple.srt");
		expect(fileSuffix("words-all", "ru", "de")).toBe("words.txt");
	});

	it("подпись перевода: язык значений, совпал с дорожкой — простой", () => {
		uiLang.value = "en";
		expect(translationLabel("ru", "de", "en")).toBe("Russian");
		expect(translationLabel("en", "de", "en")).toBe("English");
		expect(translationLabel("en", "en", "en")).toBe("Simple English");
		expect(translationLabel("de", "de", "en")).toBe("Simple German");
		uiLang.value = "ru";
		expect(translationLabel("de", "de", "ru")).toBe("Простой немецкий");
		expect(translationLabel("en", "de", "ru")).toBe("Английский");
		uiLang.value = "en";
	});

	it("файлы немецкой серии называются по паре", () => {
		const names = subtitleFiles(
			{
				video: { ...youtube, title: "Show" } as never,
				trackId: "de.human",
				lines: [line({ ru: "Привет" })],
				marked: [],
				fresh: [],
				trackLang: "de",
			},
			["srt-orig", "srt-both", "md"],
		).map((f) => f.name);
		expect(names.map((n) => n.slice(n.indexOf(".")))).toEqual([
			".de.srt",
			".de-ru.srt",
			".md",
		]);
	});
});
