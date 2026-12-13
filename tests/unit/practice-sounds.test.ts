import { describe, expect, it } from "vitest";
import { wordsOf } from "../../src/core/practice/marking";
import { lineKey } from "../../src/core/practice/phrases";
import {
	askableOf,
	isFiller,
	isSilent,
	NO_MUTED,
	soundsOf,
} from "../../src/core/practice/sounds";

const line = (text: string) => {
	const words = wordsOf(text);
	return { words, key: lineKey(text), filler: isFiller(words) };
};
const asked = (text: string, words: string[] = []) => {
	const { words: all, ...rest } = line(text);
	const list = askableOf({ words: all, ...rest }, { words, lines: [] });
	return list.map((i) => all[i]).join(" ");
};

describe("напевки", () => {
	it.each([
		["Harbor, ooh na-na", "Harbor"],
		["Got me feelin' like ooh ooh-ooh-ooh", "Got me feelin' like"],
		["la la la la sing it", "sing it"],
		["la da dee", "dee"],
		["yeah yeah yeah you know", "you know"],
		["hey hey what", "what"],
		["uh-huh that's right", "that's right"],
		["whoa, mmm, hold on", "hold on"],
	])("%s → %s", (text, want) => expect(asked(text)).toBe(want));

	// Нормальные слова правило не трогает.
	it.each([
		"Yeah, I know",
		"Hey Jude",
		"I live in LA now",
		"do it to me",
		"no no no never",
		"go go go",
		"bye-bye love",
		"well-known do-it-yourself",
		"so who are you",
		"ha, you lost",
		"a man, an owl, an era",
		"I'm in awe",
		"my mom's home",
		"da man",
	])("%s — целиком", (text) =>
		expect(soundsOf(wordsOf(text))).toEqual(new Set()),
	);

	it("каждая напевка — междометие: строка из одних напевок не спрашивается", () => {
		for (const text of ["ooh na-na", "la la", "uh-huh", "whoa oh oh"])
			expect(isSilent(line(text), NO_MUTED)).toBe(true);
	});
});

describe("убранное", () => {
	it("слово — везде, без регистра и пунктуации", () => {
		expect(asked("Brrr, stop. brrr", ["brrr"])).toBe("stop");
		expect(asked("brrrr stop", ["brrr"])).toBe("brrrr stop");
	});
	it("строка целиком", () => {
		const row = line("Skrrt skrrt go");
		expect(isSilent(row, { words: [], lines: [row.key] })).toBe(true);
		expect(isSilent(row, NO_MUTED)).toBe(false);
	});
	it("осталось одно междометие — строка молчит", () => {
		expect(isSilent(line("brrr yeah"), { words: ["brrr"], lines: [] })).toBe(
			true,
		);
		expect(isSilent(line("brrr you"), { words: ["brrr"], lines: [] })).toBe(
			false,
		);
	});
});

// Я8a: слоги напева в других языках — слова, если рядом не тот же слог.
describe("напевки не в английском", () => {
	const askedIn = (text: string, lang: "es" | "pt" | "de") => {
		const words = wordsOf(text);
		const row = {
			words,
			key: lineKey(text),
			filler: isFiller(words, lang),
			lang,
		};
		return askableOf(row, NO_MUTED)
			.map((i) => words[i])
			.join(" ");
	};

	it.each([
		["Le da la mano", "es"],
		["Ella da la vida", "es"],
		["na casa da avó", "pt"],
		["Da ist er", "de"],
	] as const)("%s — целиком", (text, lang) =>
		expect(askedIn(text, lang)).toBe(wordsOf(text).join(" ")),
	);

	it.each([
		["la la la canta", "es", "canta"],
		["na-na, ven aquí", "es", "ven aquí"],
		["ooh, la casa", "es", "la casa"],
	] as const)("%s → %s", (text, lang, want) =>
		expect(askedIn(text, lang)).toBe(want),
	);

	it("одиночный слог — строка, а не междометие", () => {
		expect(isFiller(["Da"], "es")).toBe(false);
		expect(isFiller(["la", "la"], "es")).toBe(true);
		expect(isFiller(["ooh"], "es")).toBe(true);
		// Английский — как раньше: слог напева в одиночку — междометие.
		expect(isFiller(["la"])).toBe(true);
		expect(soundsOf(wordsOf("la da dee"))).toEqual(new Set([0, 1]));
	});
});

describe("напев письмом без пробелов (Я9c)", () => {
	it("`ラララ`, `ららら`, `啦啦啦` — напев; `ララ` в «ララ・ランド» и обычные слова — нет", () => {
		// Segmenter делит напев на знаки: `ラ|ラ|ラ`, `啦|啦|啦`; хирагану склеивает в одно слово.
		expect(wordsOf("ラララ")).toEqual(["ラ", "ラ", "ラ"]);
		expect([...soundsOf(wordsOf("ラララ"), "ja")]).toEqual([0, 1, 2]);
		expect([...soundsOf(wordsOf("ららら"), "ja")]).toEqual([0]);
		expect([...soundsOf(wordsOf("啦啦啦"), "zh")]).toEqual([0, 1, 2]);
		expect([...soundsOf(wordsOf("ラララ、愛してる"), "ja")]).toEqual([0, 1, 2]);
		expect(soundsOf(wordsOf("ララ・ランド"), "ja").size).toBe(0);
		expect(soundsOf(wordsOf("日本語を勉強しています"), "ja").size).toBe(0);
		expect(isFiller(wordsOf("ラララ"), "ja")).toBe(true);
	});
});
