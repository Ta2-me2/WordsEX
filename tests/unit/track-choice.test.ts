import { describe, expect, it } from "vitest";
import { random } from "../../src/core/compare";
import type { Cue } from "../../src/core/cues";
import {
	labelInfo,
	langFromText,
	langFromUrl,
	mentionsCommentary,
	normalizeLang,
	pickWebTrack,
	sdhShare,
	type TrackCandidate,
	timingMatch,
	webTrackKind,
} from "../../src/core/track-choice";

const EN_ONLY = ["en"] as const;

const cue = (i: number, startMs: number, endMs: number, text: string): Cue => ({
	id: String(i),
	startMs,
	endMs,
	text,
});

const EN = [
	"I know we haven't made our first arrest.",
	"What are you doing here with them?",
	"It was just so hard for me to say.",
	"We have to go to the house now.",
];
const RU = [
	"Я знаю, что мы ещё никого не арестовали.",
	"Что ты здесь делаешь с ними?",
	"Мне было так трудно это сказать.",
	"Нам нужно сейчас идти домой.",
];

/** Дорожка из `count` реплик: время зависит только от зерна, текст — от номера. */
function gen(
	seed: number,
	count: number,
	opts: {
		offset?: number;
		step?: number;
		text?: (i: number) => string;
	} = {},
): Cue[] {
	const next = random(seed);
	const step = opts.step ?? 3000;
	const text = opts.text ?? ((i) => EN[i % EN.length] ?? "");
	let t = 1000;
	return Array.from({ length: count }, (_, i) => {
		t += step * 0.5 + next() * step;
		const start = Math.round(t) + (opts.offset ?? 0);
		return cue(i, start, start + 1500, text(i));
	});
}

const ru = (i: number) => RU[i % RU.length] ?? "";
const sdhText = (i: number) =>
	i % 2 === 0 ? "[door creaks]" : (EN[i % EN.length] ?? "");

const track = (
	over: Partial<TrackCandidate> & { id: string },
): TrackCandidate => ({
	label: "",
	srclang: "",
	url: "",
	fileLang: null,
	cues: [],
	...over,
});

describe("normalizeLang", () => {
	it.each<[string, string | null]>([
		["en-US", "en"],
		["ENG", "en"],
		["rus", "ru"],
		["ukr", "uk"],
		["", null],
		["und", null],
		["fr", "fr"],
		["constructor", "constructor"],
	])("%j → %j", (code, lang) => expect(normalizeLang(code)).toBe(lang));
});

describe("labelInfo", () => {
	it.each<[string, string | null, string, boolean]>([
		["Eng. full - 1", "en", "full", false],
		["Рус. форсированные - 2", "ru", "forced", false],
		["Рус. полные - 3", "ru", "full", false],
		["Рус. SDH - 3", "ru", "sdh", false],
		["Укр. повні - 2", "uk", "full", false],
		["(English) Full", "en", "full", false],
		["(English) SDH", "en", "sdh", false],
		["(Russian) Forced", "ru", "forced", false],
		["(Russian) Full (Blu-Ray CEE)", "ru", "full", false],
		["(Russian) Full (voronine)", "ru", "full", false],
		["(Ukrainian) Forced", "uk", "forced", false],
		["English [CC]", "en", "sdh", false],
		["English Commentary", "en", "unknown", true],
		["Subtitles", null, "unknown", false],
		["", null, "unknown", false],
	])("%j", (label, lang, variant, commentary) =>
		expect(labelInfo(label)).toEqual({ lang, variant, commentary }),
	);
});

describe("langFromUrl", () => {
	it.each<[string, string | null]>([
		["https://kalarona.org/subtitles/en_344458.vtt", "en"],
		["https://kalarona.org/subtitles/ru_344458.vtt", "ru"],
		["https://en.example.com/s/123.vtt", null],
		["https://x.test/sub.vtt?lang=eng", "en"],
		["https://x.test/Movie.English.srt", "en"],
		["https://x.test/agenda.vtt", null],
		["https://x.test/constructor.vtt", null],
		["not a url", null],
	])("%s → %j", (url, lang) => expect(langFromUrl(url)).toBe(lang));
});

describe("langFromText", () => {
	const repeat = (line: string, n = 5) =>
		Array.from({ length: n }, (_, i) =>
			cue(i, i * 2000, i * 2000 + 1500, line),
		);

	it("английский", () => expect(langFromText(gen(1, 50))).toBe("en"));
	it("русский", () =>
		expect(langFromText(gen(1, 50, { text: ru }))).toBe("ru"));
	it("украинский", () =>
		expect(
			langFromText(
				repeat("Привіт, як справи? Я їду до Києва, це дуже цікаво. Ґанок є."),
			),
		).toBe("uk"));
	it("испанский (Я2b-2) — испанский", () =>
		expect(
			langFromText(
				repeat("¿Dónde está el baño? No lo sé, pero la casa es grande."),
			),
		).toBe("es"));
	it("русский с латинскими двойниками", () =>
		expect(langFromText(repeat("Кoлaмбия Пикчepз представляет"))).toBe("ru"));
	it("пусто", () => expect(langFromText([])).toBeNull());
});

describe("sdhShare и mentionsCommentary", () => {
	it("доля реплик с пометками", () => {
		const cues = [
			"(THE SONG PLAYING)",
			"Hello",
			"[door creaks]",
			"JOEY: Hi",
			"Fine.",
		].map((text, i) => cue(i, i * 1000, i * 1000 + 500, text));
		expect(sdhShare(cues)).toBeCloseTo(0.6);
		expect(sdhShare([])).toBe(0);
	});

	it("«commentary» в начале дорожки", () => {
		const first = cue(0, 0, 1000, "(man) This is commentary by the operator");
		expect(mentionsCommentary([first])).toBe(true);
		expect(mentionsCommentary([cue(0, 0, 1000, "Commentators talk")])).toBe(
			false,
		);
	});
});

describe("timingMatch", () => {
	it("та же дорожка со сдвигом 450 мс — полное совпадение", () => {
		expect(timingMatch(gen(1, 600), gen(1, 600, { offset: 450 }))).toBe(1);
	});
	it("разные дорожки — малая доля", () => {
		expect(timingMatch(gen(2, 600), gen(1, 600, { text: ru }))).toBeLessThan(
			0.3,
		);
	});
	it("пустая дорожка — 0", () => {
		expect(timingMatch([], gen(1, 100))).toBe(0);
		expect(timingMatch(gen(1, 100), [])).toBe(0);
	});
	it("порядок аргументов не важен", () => {
		const a = gen(1, 300);
		const b = gen(1, 120, { offset: 300 });
		expect(timingMatch(a, b)).toBe(timingMatch(b, a));
	});
});

describe("pickWebTrack", () => {
	it("Alloha: Full раньше SDH, форсированные и украинская не берутся", () => {
		const { id, verdicts } = pickWebTrack(
			[
				track({
					id: "sdh",
					label: "(English) SDH",
					cues: gen(1, 300, { text: sdhText }),
				}),
				track({ id: "en-full", label: "(English) Full", cues: gen(1, 300) }),
				track({
					id: "ru-cee",
					label: "(Russian) Full (Blu-Ray CEE)",
					cues: gen(1, 300, { offset: 450, text: ru }),
				}),
				track({
					id: "ru-voronine",
					label: "(Russian) Full (voronine)",
					cues: gen(1, 300, { offset: 450, text: ru }),
				}),
				track({
					id: "uk-forced",
					label: "(Ukrainian) Forced",
					cues: gen(5, 20, { text: ru }),
				}),
				track({
					id: "ru-forced",
					label: "(Russian) Forced",
					cues: gen(6, 20, { text: ru }),
				}),
			],
			0,
			EN_ONLY,
		);
		expect(id).toBe("en-full");
		const byId = Object.fromEntries(verdicts.map((v) => [v.id, v]));
		expect(byId.sdh).toMatchObject({ reject: null, variant: "sdh" });
		expect(byId["uk-forced"]).toMatchObject({ lang: "uk", reject: "not-mine" });
		expect(byId["ru-forced"]).toMatchObject({ lang: "ru", reject: "not-mine" });
		expect(byId["en-full"]).toMatchObject({ langBy: "label", reject: null });
	});

	it("embf (kinogo, «Мачо и ботан»): английская полная выбрана", () => {
		const { id } = pickWebTrack(
			[
				track({
					id: "ru-forced",
					label: "Рус. форсированные - 2",
					cues: gen(5, 27, { text: ru }),
				}),
				track({ id: "en", label: "Eng. full - 1", cues: gen(1, 400) }),
				track({
					id: "ru-full",
					label: "Рус. полные - 3",
					cues: gen(1, 400, { offset: 450, text: ru }),
				}),
			],
			0,
			EN_ONLY,
		);
		expect(id).toBe("en");
	});

	it("комментарий по расхождению времени («Бойцовский клуб»)", () => {
		const { id, verdicts } = pickWebTrack(
			[
				track({ id: "en", label: "Eng. full - 1", cues: gen(2, 300) }),
				track({
					id: "ru",
					label: "Рус. полные - 3",
					cues: gen(1, 300, { text: ru }),
				}),
			],
			0,
			EN_ONLY,
		);
		expect(id).toBeNull();
		expect(verdicts[0]).toMatchObject({
			commentary: true,
			reject: "commentary",
		});
	});

	it("комментарий по тексту", () => {
		const cues = gen(1, 60);
		cues[0] = cue(
			0,
			1000,
			2500,
			"(man) This is a commentary track by the director.",
		);
		const { id, verdicts } = pickWebTrack(
			[track({ id: "en", srclang: "en", cues })],
			0,
			EN_ONLY,
		);
		expect(id).toBeNull();
		expect(verdicts[0]?.reject).toBe("commentary");
	});

	it("комментарий по подписи", () => {
		const { verdicts } = pickWebTrack(
			[track({ id: "en", label: "English Commentary", cues: gen(1, 60) })],
			0,
			EN_ONLY,
		);
		expect(verdicts[0]?.reject).toBe("commentary");
	});

	it("dexterfan.me: язык по адресу файла", () => {
		const { id, verdicts } = pickWebTrack(
			[
				track({
					id: "ru",
					url: "https://kalarona.org/subtitles/ru_344458.vtt",
					cues: gen(1, 300, { offset: 450, text: ru }),
				}),
				track({
					id: "en",
					url: "https://kalarona.org/subtitles/en_344458.vtt",
					cues: gen(1, 300),
				}),
			],
			0,
			EN_ONLY,
		);
		expect(id).toBe("en");
		expect(verdicts.find((v) => v.id === "en")).toMatchObject({
			lang: "en",
			langBy: "url",
		});
	});

	it("только текст: ни подписей, ни адресов", () => {
		const { id, verdicts } = pickWebTrack(
			[
				track({ id: "ru", cues: gen(1, 200, { offset: 450, text: ru }) }),
				track({ id: "en", cues: gen(1, 200) }),
			],
			0,
			EN_ONLY,
		);
		expect(id).toBe("en");
		expect(verdicts.find((v) => v.id === "en")?.langBy).toBe("text");
		expect(verdicts.find((v) => v.id === "ru")).toMatchObject({
			lang: "ru",
			reject: "not-mine",
		});
	});

	it("файл, кончающийся раньше середины видео, не берётся", () => {
		const cues = [
			cue(0, 1000, 2000, EN[0] ?? ""),
			cue(1, 598_000, 600_000, EN[1] ?? ""),
		];
		const minutes50 = 50 * 60_000;
		const short = pickWebTrack(
			[track({ id: "en", srclang: "en", cues })],
			minutes50,
			EN_ONLY,
		);
		expect(short.id).toBeNull();
		expect(short.verdicts[0]).toMatchObject({ covers: false, reject: "short" });
		// Длительность неизвестна — не судим (DECISIONS п. 49).
		expect(
			pickWebTrack([track({ id: "en", srclang: "en", cues })], 0, EN_ONLY).id,
		).toBe("en");
	});

	it("пустая дорожка", () => {
		const { id, verdicts } = pickWebTrack(
			[track({ id: "en", srclang: "en" })],
			0,
			EN_ONLY,
		);
		expect(id).toBeNull();
		expect(verdicts[0]?.reject).toBe("empty");
	});

	it("две английские без пометки вида: берётся без звуков", () => {
		const noisy = gen(1, 200, {
			text: (i) => (i % 5 === 0 ? "[door creaks]" : (EN[i % EN.length] ?? "")),
		});
		const { id } = pickWebTrack(
			[
				track({ id: "noisy", srclang: "en", cues: noisy }),
				track({ id: "clean", srclang: "en", cues: gen(2, 200) }),
			],
			0,
			EN_ONLY,
		);
		expect(id).toBe("clean");
	});

	it("srclang главнее подписи", () => {
		const { verdicts } = pickWebTrack(
			[track({ id: "x", srclang: "en", label: "Русские", cues: gen(1, 60) })],
			0,
			EN_ONLY,
		);
		expect(verdicts[0]).toMatchObject({ lang: "en", langBy: "srclang" });
	});

	it("язык из самого файла главнее подписи и адреса", () => {
		const { verdicts } = pickWebTrack(
			[
				track({
					id: "x",
					fileLang: "en",
					label: "Русские",
					cues: gen(1, 60),
				}),
			],
			0,
			EN_ONLY,
		);
		expect(verdicts[0]).toMatchObject({ lang: "en", langBy: "file" });
	});

	it("нет дорожек — нет выбора", () => {
		expect(pickWebTrack([], 0, EN_ONLY)).toEqual({
			id: null,
			lang: null,
			verdicts: [],
		});
	});
});

describe("webTrackKind", () => {
	const verdict = (variant: "sdh" | "full", share: number) => ({
		id: "x",
		lang: "en",
		langBy: "label" as const,
		variant,
		commentary: false,
		sdhShare: share,
		endMs: 1000,
		covers: true,
		reject: null,
	});
	it("SDH по подписи — cc", () =>
		expect(webTrackKind(verdict("sdh", 0))).toBe("cc"));
	it("полная, но с пометками звуков — cc", () =>
		expect(webTrackKind(verdict("full", 0.3))).toBe("cc"));
	it("полная без пометок — human", () =>
		expect(webTrackKind(verdict("full", 0))).toBe("human"));
});

// Я2b-2: язык дорожки и выбор среди изучаемых (F17).
const DE_LINES = [
	"Ich weiß nicht, wovon du redest.",
	"Wir müssen hier raus, bevor sie zurückkommen.",
	"Ist das der Mann, den du am Bahnhof gesehen hast?",
	"Es war so schwer für mich, das zu sagen.",
];
const de = (i: number) => DE_LINES[i % DE_LINES.length] ?? "";

describe("язык по подписи, коду и адресу (Я2b-2)", () => {
	it.each<[string, string | null]>([
		["Deutsch", "de"],
		["German [CC]", "de"],
		["Немецкие", "de"],
		["(Spanish) Full", "es"],
		["Español", "es"],
		["Espanol latino", "es"],
		["Français", "fr"],
		["Italiano - forced", "it"],
		["Norsk", "nb"],
		["Português (Brasil)", "pt"],
		["日本語", "ja"],
		["ger", "de"],
		// Двухбуквенные коды, кроме en/ru/uk, в подписи — не язык: «it» бывает и словом.
		["Is it full?", null],
		["it", null],
	])("%j → %j", (label, lang) => expect(labelInfo(label).lang).toBe(lang));

	it("трёхбуквенные коды и английские названия", () => {
		expect(normalizeLang("deu")).toBe("de");
		expect(normalizeLang("nor")).toBe("nb");
		expect(normalizeLang("German")).toBe("de");
	});

	it("адрес: название и трёхбуквенный код — сразу, двухбуквенный — только с `wide`", () => {
		expect(langFromUrl("https://x.test/Movie.German.srt")).toBe("de");
		expect(langFromUrl("https://x.test/sub.vtt?lang=spa")).toBe("es");
		expect(langFromUrl("https://x.test/subs/de.vtt")).toBeNull();
		expect(langFromUrl("https://x.test/subs/de.vtt", true)).toBe("de");
	});

	it("двухбуквенный код в адресе уступает тексту: `/it/` в пути, а текст немецкий", () => {
		const { verdicts } = pickWebTrack(
			[
				track({
					id: "a",
					url: "https://x.test/it/1.vtt",
					cues: gen(1, 50, { text: de }),
				}),
			],
			0,
			["de"],
		);
		expect(verdicts[0]).toMatchObject({ lang: "de", langBy: "text" });
	});

	it("`srclang` `no` и `iw` — коды Words `nb` и `he`", () => {
		const { verdicts } = pickWebTrack(
			[
				track({ id: "no", srclang: "no", cues: gen(1, 50) }),
				track({ id: "iw", srclang: "iw", cues: gen(2, 50) }),
			],
			0,
			["nb"],
		);
		expect(verdicts.map((v) => v.lang)).toEqual(["nb", "he"]);
	});
});

describe("pickWebTrack: изучаемые языки (Я2b-2)", () => {
	const both = [
		track({ id: "en", cues: gen(1, 600) }),
		track({ id: "de", cues: gen(1, 600, { text: de, offset: 300 }) }),
	];

	it("изучаем de и en — немецкая: язык звука сайт не сообщает, первый изучаемый по каталогу", () => {
		expect(pickWebTrack(both, 0, ["de", "en"])).toMatchObject({
			id: "de",
			lang: "de",
		});
	});

	it("изучаем только en — английская; немецкая «не ваш язык»", () => {
		const { id, verdicts } = pickWebTrack(both, 0, ["en"]);
		expect(id).toBe("en");
		expect(verdicts.find((v) => v.id === "de")?.reject).toBe("not-mine");
	});

	it("изучаем только fr — дорожки нет", () => {
		expect(pickWebTrack(both, 0, ["fr"])).toMatchObject({
			id: null,
			lang: null,
		});
	});

	it("комментарий на изучаемом языке узнаётся по времени и у немецкой", () => {
		const { verdicts } = pickWebTrack(
			[
				track({ id: "de", cues: gen(1, 600, { text: de }) }),
				track({ id: "ru", cues: gen(1, 600, { text: ru, offset: 450 }) }),
				track({ id: "de-com", cues: gen(9, 600, { text: de }) }),
			],
			0,
			["de"],
		);
		expect(verdicts.map((v) => [v.id, v.reject])).toEqual([
			["de", null],
			["ru", "not-mine"],
			["de-com", "commentary"],
		]);
	});
});
