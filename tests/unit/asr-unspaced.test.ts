// Я9a: японский и тайский ASR — куски без пробелов → слова `tokenize`, фразы с U+200B (п. 100, 289).
import { describe, expect, it } from "vitest";
import { parseAsrJson3 } from "../../src/adapters/platforms/youtube/json3";
import { segmentWords, wordRange } from "../../src/core/asr";
import {
	joinWords,
	splitWords,
	tokenize,
	WORD_GAP,
	withoutGaps,
} from "../../src/core/cues";
import { alignPhrases } from "../../src/core/llm/align";
import ja from "../fixtures/json3-asr-ja.json";

describe("parseAsrJson3: японский", () => {
	const words = parseAsrJson3(ja);

	it("куски склеены в слова tokenize, даже через границу событий", () => {
		expect(words.map((w) => w.text)).toEqual([
			"こんにちは",
			"1",
			"月",
			"の",
			// В контексте Segmenter делит 終|わりに — хвост хираганы липнет.
			"終わりに",
			"仕事",
			"で",
			"東京",
			"に",
			"行きました",
			"帰り",
			"に",
			"本屋",
			"と",
			"喫茶店",
			"に",
			"も",
			"行きました",
			"いいです",
			"ね",
		]);
	});

	it("слово начинается с куска, где оно начинается; смена говорящего — с куском", () => {
		const at = (text: string, n = 0) => words.filter((w) => w.text === text)[n];
		expect(at("行きました")?.startMs).toBe(5400);
		expect(at("行きました", 1)?.startMs).toBe(11280);
		expect(at("喫茶店")?.startMs).toBe(10440);
		expect(at("いいです")).toMatchObject({ startMs: 14200, turn: true });
		expect(words.filter((w) => w.turn)).toHaveLength(1);
	});

	it("каждое слово — ровно один токен, равный себе", () => {
		for (const w of words)
			expect(tokenize(w.text).map((t) => t.text)).toEqual([w.text]);
	});

	it("фразы: слова через U+200B, номера токенов — номера слов потока", () => {
		const cues = segmentWords(words);
		expect(cues.length).toBeGreaterThan(1);
		for (const cue of cues) {
			const [from, to] = wordRange(cue.id) ?? [0, -1];
			expect(cue.text).not.toContain(" ");
			expect(tokenize(cue.text).map((t) => t.text)).toEqual(
				words.slice(from, to + 1).map((w) => w.text),
			);
		}
		expect(cues.map((c) => withoutGaps(c.text))).toEqual([
			"こんにちは",
			"1月の終わりに",
			"仕事で東京に行きました",
			"帰りに本屋と喫茶店にも行きました",
			"いいですね",
		]);
	});
});

describe("parseAsrJson3: пауза — граница склейки", () => {
	it("хвост после паузы не липнет к слову до неё", () => {
		const json = {
			events: [
				{
					tStartMs: 7000,
					segs: [
						{ utf8: "飲み" },
						{ utf8: "まし", tOffsetMs: 300 },
						{ utf8: "た", tOffsetMs: 500 },
					],
				},
				{
					tStartMs: 13000,
					segs: [{ utf8: "いい" }, { utf8: "です", tOffsetMs: 300 }],
				},
			],
		};
		expect(parseAsrJson3(json).map((w) => [w.text, w.startMs])).toEqual([
			["飲みました", 7000],
			["いいです", 13000],
		]);
	});
});

describe("joinWords и splitWords", () => {
	it("пробел между словами с пробелами, U+200B рядом с письмом без пробелов", () => {
		expect(joinWords(["I", "like", "寿司", "and", "it"])).toBe(
			`I like${WORD_GAP}寿司${WORD_GAP}and it`,
		);
		expect(splitWords(joinWords(["東京", "に", "go", "now"]))).toEqual([
			"東京",
			"に",
			"go",
			"now",
		]);
	});

	it("тайский: слова потока через U+200B делятся обратно", () => {
		const th = ["ฉัน", "ชอบ", "กิน", "ข้าว"];
		expect(tokenize(joinWords(th)).map((t) => t.text)).toEqual(th);
	});
});

describe("alignPhrases: японская пачка", () => {
	const cues = segmentWords(parseAsrJson3(ja));

	it("модель вернула фразы без разделителей — номера слов целы", () => {
		const phrases = cues.map((c) => withoutGaps(c.text));
		const aligned = alignPhrases(cues, phrases);
		expect(aligned.ok).toBe(true);
		if (!aligned.ok) return;
		expect(aligned.phrases.map((p) => p.id)).toEqual(cues.map((c) => c.id));
		for (const p of aligned.phrases) {
			const [from, to] = wordRange(p.id) ?? [0, -1];
			expect(tokenize(p.text)).toHaveLength(to - from + 1);
		}
	});
});
