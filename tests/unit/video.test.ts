import { describe, expect, it } from "vitest";
import {
	deckPath,
	episodeCode,
	fileBase,
	parseTrackId,
	trackIdOf,
	trackKey,
	type VideoMeta,
	videoKey,
} from "../../src/core/video";

describe("ключи", () => {
	it("videoKey и trackKey", () => {
		expect(videoKey("netflix", "81946364")).toBe("netflix:81946364");
		expect(trackKey("netflix:81946364", "en.cc")).toBe(
			"netflix:81946364:en.cc",
		);
	});

	it("trackId: язык и вид туда и обратно", () => {
		expect(trackIdOf("en", "human")).toBe("en.human");
		expect(parseTrackId("en-gb.cc")).toEqual({ lang: "en-gb", kind: "cc" });
		expect(parseTrackId("en")).toBeNull();
		expect(parseTrackId("en.forced")).toBeNull();
	});
});

const base = { videoId: "1", durationMs: 0 } as const;

describe("episodeCode (F9)", () => {
	it("серия, серия без сезона, фильм и YouTube", () => {
		const show = { ...base, platform: "netflix", show: "Friends" } as const;
		expect(episodeCode({ ...show, season: 2, episode: 5, title: "x" })).toBe(
			"S02E05",
		);
		expect(episodeCode({ ...show, episode: 5, title: "x" })).toBe("E05");
		expect(episodeCode({ ...base, platform: "netflix", title: "Heat" })).toBe(
			null,
		);
		expect(
			episodeCode({
				...base,
				platform: "youtube",
				channel: "C",
				title: "T",
			}),
		).toBe(null);
	});
});

describe("deckPath (F9)", () => {
	const cases: [string, VideoMeta, boolean, ReturnType<typeof deckPath>][] = [
		[
			"серия Netflix",
			{
				...base,
				platform: "netflix",
				show: "Friends",
				season: 2,
				episode: 5,
				title: "The One",
			},
			false,
			{ parent: "Friends", name: "S02E05" },
		],
		[
			"серия Netflix · на слух",
			{
				...base,
				platform: "netflix",
				show: "Friends",
				season: 2,
				episode: 5,
				title: "",
			},
			true,
			{ parent: "Friends", name: "S02E05 · на слух" },
		],
		[
			"мини-сериал без сезона",
			{
				...base,
				platform: "netflix",
				show: "Chernobyl",
				episode: 3,
				title: "",
			},
			false,
			{ parent: "Chernobyl", name: "E03" },
		],
		[
			"фильм Netflix — одна колода",
			{ ...base, platform: "netflix", title: "Glass Onion" },
			true,
			{ name: "Glass Onion · на слух" },
		],
		[
			"YouTube — канал › название",
			{ ...base, platform: "youtube", channel: "Vox", title: "Why cities" },
			false,
			{ parent: "Vox", name: "Why cities" },
		],
		[
			"YouTube без названия — videoId",
			{ ...base, platform: "youtube", videoId: "OnXVUXktKxQ", title: "" },
			false,
			{ name: "OnXVUXktKxQ" },
		],
	];
	it.each(cases)("%s", (_, video, hear, expected) => {
		expect(deckPath(video, hear)).toEqual(expected);
	});

	it("до 60 символов режется только название, суффикс входит в лимит", () => {
		const title = "A".repeat(80);
		const video: VideoMeta = {
			...base,
			platform: "youtube",
			channel: "C",
			title,
		};
		const plain = deckPath(video).name;
		const hear = deckPath(video, true).name;
		expect(plain).toHaveLength(60);
		expect(plain.endsWith("…")).toBe(true);
		expect(hear).toHaveLength(60);
		expect(hear.endsWith("… · на слух")).toBe(true);
		expect(deckPath({ ...video, title: "A".repeat(60) }).name).toBe(
			"A".repeat(60),
		);
	});

	it("эмодзи на границе обрезки не оставляет одинокий суррогат", () => {
		const video: VideoMeta = {
			platform: "youtube",
			videoId: "v",
			title: `${"x".repeat(58)}😀yyy`,
			durationMs: 0,
		};
		expect(deckPath(video).name).toBe(`${"x".repeat(58)}…`);
	});
});

describe("fileBase", () => {
	const base: VideoMeta = {
		platform: "youtube",
		videoId: "x",
		title: "t",
		durationMs: 0,
	};

	it("запрещённые символы — пробел, точки по краям срезаны", () => {
		expect(fileBase({ ...base, title: "a/b:c." })).toBe("a b c");
	});

	it("серия: сериал и код", () => {
		expect(
			fileBase({
				...base,
				platform: "netflix",
				show: "Severance",
				season: 1,
				episode: 3,
				title: "T",
			}),
		).toBe("Severance S01E03");
	});

	it("пусто — запасное имя", () => {
		expect(fileBase({ ...base, title: "", videoId: "" })).toBe("Words EX");
	});
});
