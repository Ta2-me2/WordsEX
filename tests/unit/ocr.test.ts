import { describe, expect, it } from "vitest";
import type { Cue } from "../../src/core/cues";
import { bundleReader } from "../../src/core/dictionary";
import {
	fixOcr,
	fixOcrToken,
	innerVariant,
	isKnownWord,
} from "../../src/core/ocr";

const E = { pos: [], senses: [] };
const WORDS = [
	"it",
	"i",
	"island",
	"in",
	"if",
	"please",
	"will",
	"slim",
	"like",
	"know",
	"was",
	"just",
	"so",
	"hard",
	"the",
	"here",
	"go",
	"you",
];
const reader = bundleReader({
	lemmas: Object.fromEntries(WORDS.map((w) => [w, E])),
	forms: {},
});

const cue = (text: string, over: Partial<Cue> = {}): Cue => ({
	id: "7",
	startMs: 1000,
	endMs: 2000,
	text,
	...over,
});
const fix = async (text: string) =>
	(await fixOcr([cue(text)], reader))[0]?.text;

describe("innerVariant", () => {
	it.each<[string, string | null]>([
		["pIease", "please"],
		["WiII", "Will"],
		["SIim", "Slim"],
		["BIG", null],
		["WIII", null],
		["I'm", null],
		["McIntosh", "Mclntosh"],
		["hello", null],
	])("%s → %j", (token, expected) =>
		expect(innerVariant(token)).toBe(expected),
	);
});

describe("isKnownWord", () => {
	it("слово, регистр и стяжение через начало", async () => {
		expect(await isKnownWord(reader, "Please")).toBe(true);
		expect(await isKnownWord(reader, "you're")).toBe(true);
		expect(await isKnownWord(reader, "Mclntosh")).toBe(false);
	});
});

describe("fixOcrToken", () => {
	const known = async (word: string) => WORDS.includes(word.toLowerCase());
	it("lt и l — без словаря", async () => {
		const never = async () => false;
		expect(await fixOcrToken("lt", never)).toBe("It");
		expect(await fixOcrToken("l", never)).toBe("I");
		expect(await fixOcrToken("lt's", never)).toBe("It's");
	});
	it("l в начале неизвестного слова — только если исправленное известно", async () => {
		expect(await fixOcrToken("lsland", known)).toBe("Island");
		expect(await fixOcrToken("lol", known)).toBeNull();
	});
});

describe("fixOcr", () => {
	it.each<[string, string]>([
		["lt was just so hard.", "It was just so hard."],
		["l know.", "I know."],
		["l'm here, l’ll go.", "I'm here, I’ll go."],
		["pIease", "please"],
		["WiII you?", "Will you?"],
		["SIim", "Slim"],
		["lsland", "Island"],
		["ln the", "In the"],
		["lf you go", "If you go"],
	])("%j → %j", async (from, to) => expect(await fix(from)).toBe(to));

	it.each(["like", "McIntosh", "BIG", "Lisa", "lol", "Hello there."])(
		"без изменений: %j",
		async (text) => expect(await fix(text)).toBe(text),
	);

	it("id, время и speakers сохраняются, нетронутая реплика — та же", async () => {
		const original = cue("lt was hard.", { speakers: ["Deb"] });
		const untouched = cue("Hello.");
		const [fixed, same] = await fixOcr([original, untouched], reader);
		expect(fixed).toEqual({ ...original, text: "It was hard." });
		expect(same).toBe(untouched);
	});

	it("несколько исправлений в одной реплике по смещениям", async () => {
		expect(await fix("lt was pIease, l know. WiII you go?")).toBe(
			"It was please, I know. Will you go?",
		);
	});
});
