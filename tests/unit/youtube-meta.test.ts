import { describe, expect, it } from "vitest";
import { youtubeMeta } from "../../src/adapters/platforms/youtube/meta";
import { youtubeTrackId } from "../../src/adapters/platforms/youtube/tracks";

describe("youtubeMeta", () => {
	it("канал, название и длительность из videoDetails", () => {
		expect(
			youtubeMeta({
				videoId: "OnXVUXktKxQ",
				title: " How to speak ",
				author: "MIT OpenCourseWare",
				lengthSeconds: "3778",
			}),
		).toEqual({
			platform: "youtube",
			videoId: "OnXVUXktKxQ",
			title: "How to speak",
			channel: "MIT OpenCourseWare",
			durationMs: 3_778_000,
		});
	});

	it("нет автора и длительности — без канала, 0", () => {
		expect(youtubeMeta({ videoId: "x", title: "T" })).toEqual({
			platform: "youtube",
			videoId: "x",
			title: "T",
			durationMs: 0,
		});
	});

	it("без videoId — null", () => {
		expect(youtubeMeta({ title: "T" })).toBeNull();
		expect(youtubeMeta(undefined)).toBeNull();
	});
});

describe("youtubeTrackId", () => {
	it.each([
		[{ languageCode: "en" }, "en.human"],
		[{ languageCode: "en-GB" }, "en-gb.human"],
		[{ languageCode: "en", kind: "asr" }, "en.asr"],
	])("%o → %s", (track, id) => {
		expect(youtubeTrackId({ baseUrl: "", ...track })).toBe(id);
	});
});
