import { describe, expect, it } from "vitest";
import { parseAsrJson3 } from "../../src/adapters/platforms/youtube/json3";
import { segmentWords, wordRange } from "../../src/core/asr";
import type { Cue } from "../../src/core/cues";
import { alignPhrases } from "../../src/core/llm/align";
import { parseAsrBatch } from "../../src/core/llm/parse";
import answer from "../fixtures/asr-llm-answer.json";
import asr from "../fixtures/json3-asr.json";

// Пачка автосубтитров: эвристические фразы с id-диапазонами слов (этап 11b).
function batchOf(...texts: string[]): Cue[] {
	let at = 0;
	return texts.map((text) => {
		const n = text.split(" ").length;
		const cue = {
			id: `${at}-${at + n - 1}`,
			startMs: at * 300,
			endMs: (at + n) * 300,
			text,
		};
		at += n;
		return cue;
	});
}

const ok = (batch: Cue[], phrases: string[]) => {
	const out = alignPhrases(batch, phrases);
	if (!out.ok) throw new Error(out.reason);
	return out.phrases.map(({ id, text }) => [id, text]);
};

describe("alignPhrases", () => {
	const batch = batchOf("so we went down there", "and then nobody came back");

	it("слова совпали: диапазоны по фразам модели, текст с пунктуацией", () => {
		expect(
			ok(batch, ["So we went down there,", "and then nobody came back."]),
		).toEqual([
			["0-4", "So we went down there,"],
			["5-9", "and then nobody came back."],
		]);
	});

	it("фраза модели склеивает эвристические и режет иначе", () => {
		expect(
			ok(batch, ["So we went down there and then", "nobody came back."]),
		).toEqual([
			["0-6", "So we went down there and then"],
			["7-9", "nobody came back."],
		]);
	});

	it("регистр и вид апострофа не важны", () => {
		const b = batchOf("we don't know");
		expect(ok(b, ["We don’t KNOW."])).toEqual([["0-2", "We don’t KNOW."]]);
	});

	it("модель заменила слово: граница на месте, текст — слова потока", () => {
		const b = batchOf("i'm gonna go now and then we eat soon tonight");
		expect(
			ok(b, ["I'm going to go now,", "and then we eat soon tonight."]),
		).toEqual([
			["0-3", "i'm gonna go now"],
			["4-9", "and then we eat soon tonight."],
		]);
	});

	it("модель выкинула слово: оно уходит к фразе слева, дыр нет", () => {
		expect(
			ok(batch, ["So we went down there and", "nobody came back."]),
		).toEqual([
			["0-6", "so we went down there and then"],
			["7-9", "nobody came back."],
		]);
	});

	it("выкинуто первое слово: оно уходит к первой фразе", () => {
		const b = batchOf("um so we went down there and then nobody came back");
		expect(ok(b, ["So we went down there and then nobody came back."])).toEqual(
			[["0-10", "um so we went down there and then nobody came back"]],
		);
	});

	it("совпало меньше 90% слов — не годен", () => {
		const out = alignPhrases(batch, ["Something else entirely, my friend."]);
		expect(out).toMatchObject({ ok: false });
	});

	it("фраза модели ни на что не легла — не годен", () => {
		const out = alignPhrases(batch, [
			"So we went down there",
			"Hello world!",
			"and then nobody came back",
		]);
		expect(out).toMatchObject({ ok: false });
	});

	it("пустые фразы и пустой ответ — не годен", () => {
		expect(alignPhrases(batch, [])).toMatchObject({ ok: false });
		expect(
			alignPhrases(batch, [
				"",
				"so we went down there and then nobody came back",
			]),
		).toMatchObject({ ok: false });
	});

	it("фраза пачки не по словам (id не сходится с текстом) — не годен", () => {
		const bad = [{ id: "0-1", startMs: 0, endMs: 1, text: "one two three" }];
		expect(alignPhrases(bad, ["One two three."])).toMatchObject({ ok: false });
	});
});

describe("нарезка LLM на настоящих автосубтитрах (6xQ8LQfkBg4)", () => {
	// Эвристические фразы первых 46 слов: предложение про GPT-3 (15–35) у них разрезано.
	const batch = segmentWords(parseAsrJson3(asr)).filter(
		(cue) => (wordRange(cue.id)?.[1] ?? 0) <= 45,
	);

	it("предложение модели длиннее двух строк режется заново, по его смыслу; перевод у частей один", () => {
		const out = parseAsrBatch(JSON.stringify(answer), batch);
		if (!out.ok) throw new Error(out.reason);
		expect(out.value.map((i) => i.id)).toEqual([
			"0-6",
			"7-14",
			"15-22",
			"23-35",
			"36-45",
		]);
		expect(out.value.slice(2, 4).map((i) => [i.en, i.ru])).toEqual([
			["Another year after that, GPT-3, the AI model", answer.phrases[2]?.ru],
			[
				"that would eventually power the first version of ChatGPT, was about this big.",
				answer.phrases[2]?.ru,
			],
		]);
		// Идиома — в тексте своей фразы, номера слов от начала фразы.
		expect(out.value[4]?.idioms).toEqual([
			{ tokens: [6, 7], expr: "so did", meaning: "так же и" },
		]);
	});
});

describe("parseAsrBatch", () => {
	const batch = batchOf("so we went down there", "and then nobody came back");
	const reply = (phrases: unknown) => JSON.stringify({ phrases });

	it("не JSON, не по схеме, пустой перевод — не годен", () => {
		expect(parseAsrBatch("мусор", batch)).toMatchObject({ ok: false });
		expect(parseAsrBatch(reply([{ text: "x" }]), batch)).toMatchObject({
			ok: false,
			reason: "не по схеме",
		});
		expect(
			parseAsrBatch(
				reply([
					{
						text: "So we went down there and then nobody came back.",
						ru: " ",
						idioms: [],
					},
				]),
				batch,
			),
		).toMatchObject({ ok: false });
	});

	it("идиома, которой нет в тексте фразы, отбрасывается, перевод остаётся", () => {
		const out = parseAsrBatch(
			reply([
				{
					text: "So we went down there and then nobody came back.",
					ru: "Мы спустились туда, и никто не вернулся.",
					idioms: [
						{ expr: "went down", meaning: "спустились" },
						{ expr: "kick the bucket", meaning: "умереть" },
					],
				},
			]),
			batch,
		);
		if (!out.ok) throw new Error(out.reason);
		expect(out.value).toEqual([
			{
				id: "0-9",
				en: "So we went down there and then nobody came back.",
				ru: "Мы спустились туда, и никто не вернулся.",
				idioms: [{ tokens: [2, 3], expr: "went down", meaning: "спустились" }],
			},
		]);
	});
});
