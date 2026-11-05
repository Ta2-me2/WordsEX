import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	parseAsrJson3,
	parseJson3,
} from "../../src/adapters/platforms/youtube/json3";
import {
	findKey,
	transcriptParams,
	transcriptRequest,
	transcriptToJson3,
} from "../../src/adapters/platforms/youtube/transcript";

const read = (name: string) =>
	JSON.parse(readFileSync(`tests/fixtures/${name}`, "utf8")) as unknown;
const transcript = read("e2e-transcript.json");

const pageData = (id: string) => ({
	currentVideoEndpoint: { watchEndpoint: { videoId: id } },
	engagementPanels: [
		{ a: { getTranscriptEndpoint: { params: `e2e-params-${id}` } } },
	],
});

describe("findKey", () => {
	it("ищет вглубь через массивы; глубже предела не идёт", () => {
		expect(findKey({ a: [{ b: { key: 7 } }] }, "key")).toBe(7);
		expect(findKey({ a: { b: { key: 7 } } }, "key", 1)).toBeUndefined();
		expect(findKey(null, "key")).toBeUndefined();
	});
});

describe("transcriptParams", () => {
	it("параметры своего видео; чужое видео и их отсутствие — null", () => {
		expect(transcriptParams(pageData("abc"), "abc")).toBe("e2e-params-abc");
		expect(transcriptParams(pageData("abc"), "xyz")).toBeNull();
		expect(transcriptParams({ a: 1 }, "abc")).toBeNull();
		expect(
			transcriptParams(
				{ x: { getTranscriptEndpoint: { params: "p" } } },
				"abc",
			),
		).toBe("p");
	});
});

describe("transcriptRequest", () => {
	it("POST с версией клиента и params в теле", () => {
		const init = transcriptRequest("P", "2.1");
		expect(init.method).toBe("POST");
		expect(init.headers).toMatchObject({
			"x-youtube-client-version": "2.1",
		});
		expect(JSON.parse(String(init.body))).toEqual({
			context: {
				client: { clientName: "WEB", clientVersion: "2.1", hl: "en" },
			},
			params: "P",
		});
	});
});

describe("transcriptToJson3", () => {
	it("дорожка от людей: те же фразы, что у timedtext; глава отброшена", () => {
		const json = transcriptToJson3(transcript, false);
		expect(parseJson3(json)).toEqual(parseJson3(read("e2e-cues.json3")));
	});

	it("автосубтитры: время слов равномерно по сегменту", () => {
		const json = transcriptToJson3(
			{
				a: {
					transcriptSegmentRenderer: {
						startMs: "1000",
						endMs: "2500",
						snippet: { runs: [{ text: "hello big world" }] },
					},
				},
			},
			true,
		);
		expect(parseAsrJson3(json).map((w) => [w.text, w.startMs])).toEqual([
			["hello", 1000],
			["big", 1500],
			["world", 2000],
		]);
	});

	it("пусто, плохие и пустые сегменты — null", () => {
		expect(transcriptToJson3({}, false)).toBeNull();
		expect(transcriptToJson3(null, true)).toBeNull();
		const bad = (startMs: string, endMs: string, text: string) => ({
			transcriptSegmentRenderer: {
				startMs,
				endMs,
				snippet: { simpleText: text },
			},
		});
		expect(
			transcriptToJson3(
				[bad("5", "5", "x"), bad("1", "2", "  "), bad("a", "2", "x")],
				false,
			),
		).toBeNull();
	});
});
