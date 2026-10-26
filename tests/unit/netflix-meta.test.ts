// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	mergeBlocks,
	netflixMeta,
	parsePlayerMeta,
	parseTitleBlock,
} from "../../src/adapters/platforms/netflix/meta";
import { netflixTrackId } from "../../src/adapters/platforms/netflix/tracks";

const block = (html: string) => {
	const el = document.createElement("div");
	el.setAttribute("data-uia", "video-title");
	el.innerHTML = html;
	return el;
};

describe("parseTitleBlock — метаданные из панели плеера", () => {
	it.each([
		[
			"серия",
			"<h4>Friends</h4><span>S2:E5</span><span>The One with Five Steaks</span>",
			{
				show: "Friends",
				season: 2,
				episode: 5,
				title: "The One with Five Steaks",
			},
		],
		[
			"серия без названия",
			"<h4>Fake Show</h4><span>S1:E1</span>",
			{ show: "Fake Show", season: 1, episode: 1, title: "" },
		],
		[
			"мини-сериал",
			"<h4>Chernobyl</h4><span>E3</span><span>Open Wide, O Earth</span>",
			{ show: "Chernobyl", episode: 3, title: "Open Wide, O Earth" },
		],
		[
			"интерфейс не на английском",
			"<h4>Друзья</h4><span>С2 : Э5</span>",
			{ show: "Друзья", season: 2, episode: 5, title: "" },
		],
		["фильм — заголовок", "<h4>Glass Onion</h4>", { title: "Glass Onion" }],
		["фильм — просто текст", "Glass Onion", { title: "Glass Onion" }],
		[
			"не номер серии — фильм",
			"<h4>Glass Onion</h4><span>A Knives Out Mystery</span>",
			{ title: "Glass Onion" },
		],
	])("%s", (_, html, expected) => {
		expect(parseTitleBlock(block(html))).toEqual(expected);
	});

	it("нет блока или он пуст — null", () => {
		expect(parseTitleBlock(null)).toBeNull();
		expect(parseTitleBlock(block("  "))).toBeNull();
	});
});

describe("netflixMeta", () => {
	it("блок и длительность API плеера", () => {
		expect(
			netflixMeta(
				"1001",
				{ show: "S", season: 1, episode: 2, title: "T" },
				1234.6,
			),
		).toEqual({
			platform: "netflix",
			videoId: "1001",
			show: "S",
			season: 1,
			episode: 2,
			title: "T",
			durationMs: 1235,
		});
	});

	it("без блока — пустое название, без длительности — 0", () => {
		expect(netflixMeta("1", null, Number.NaN)).toEqual({
			platform: "netflix",
			videoId: "1",
			title: "",
			durationMs: 0,
		});
	});
});

describe("netflixTrackId", () => {
	const track = {
		trackId: "T:2:0;1;en;0;0;3;0;",
		isNoneTrack: false,
		isForcedNarrative: false,
	};
	it("английская без CC и CC", () => {
		expect(
			netflixTrackId({ ...track, bcp47: "en", rawTrackType: "SUBTITLES" }),
		).toBe("en.human");
		expect(
			netflixTrackId({
				...track,
				bcp47: "en-GB",
				rawTrackType: "CLOSEDCAPTIONS",
			}),
		).toBe("en-gb.cc");
	});
});

const meta = (name: string): unknown =>
	JSON.parse(readFileSync(resolve("tests/fixtures", name), "utf8"));

// Фикстуры — `videoMetadata[videoId]` из разведки 5a/5b (живой Netflix, 26.10.2026), без картинок.
// У сериала из списков серий оставлена только текущая (снята целиком), остальные разведка обрезала.
describe("parsePlayerMeta — ответ плеера", () => {
	it("фильм", () => {
		expect(parsePlayerMeta(meta("netflix-meta-movie.json"))).toEqual({
			title: "Spider-Man: No Way Home",
		});
	});

	it("серия второго сезона: сезон и номер по currentEpisode", () => {
		expect(parsePlayerMeta(meta("netflix-meta-show.json"))).toEqual({
			show: "Cyberpunk: Edgerunners",
			season: 2,
			episode: 6,
			title: "Everything Hate",
		});
	});

	it("серии нет в списке — только сериал", () => {
		const show = meta("netflix-meta-show.json") as {
			_metadataObject: { video: { currentEpisode: number } };
		};
		show._metadataObject.video.currentEpisode = 1;
		expect(parsePlayerMeta(show)).toEqual({
			show: "Cyberpunk: Edgerunners",
			title: "",
		});
	});

	it("номера серий скрыты — без сезона и номера", () => {
		const show = meta("netflix-meta-show.json") as {
			_metadataObject: { video: { hiddenEpisodeNumbers: boolean } };
		};
		show._metadataObject.video.hiddenEpisodeNumbers = true;
		expect(parsePlayerMeta(show)).toEqual({
			show: "Cyberpunk: Edgerunners",
			title: "Everything Hate",
		});
	});

	it("мусор — null", () => {
		expect(parsePlayerMeta(null)).toBeNull();
		expect(parsePlayerMeta({ _metadataObject: { video: {} } })).toBeNull();
	});
});

describe("mergeBlocks", () => {
	const dom = (html: string) => parseTitleBlock(block(html));

	it("сериал: сезон из ответа плеера, в панели — только E6", () => {
		expect(
			mergeBlocks(
				parsePlayerMeta(meta("netflix-meta-show.json")),
				dom(
					"<h4>Cyberpunk: Edgerunners</h4><span>E6</span><span>Everything Hate</span>",
				),
			),
		).toEqual({
			show: "Cyberpunk: Edgerunners",
			season: 2,
			episode: 6,
			title: "Everything Hate",
		});
	});

	it("плеер не нашёл серию — номер и название из панели", () => {
		expect(
			mergeBlocks(
				{ show: "Cyberpunk: Edgerunners", title: "" },
				dom(
					"<h4>Cyberpunk: Edgerunners</h4><span>E6</span><span>Everything Hate</span>",
				),
			),
		).toEqual({
			show: "Cyberpunk: Edgerunners",
			episode: 6,
			title: "Everything Hate",
		});
	});

	it("панель о другом (прошлая серия, другой сериал) — только плеер", () => {
		expect(
			mergeBlocks(
				{ title: "Spider-Man: No Way Home" },
				dom("<h4>Fake Show</h4><span>S1:E1</span>"),
			),
		).toEqual({ title: "Spider-Man: No Way Home" });
	});

	it("нет ответа плеера — DOM; ничего нет — null", () => {
		expect(mergeBlocks(null, dom("<h4>Glass Onion</h4>"))).toEqual({
			title: "Glass Onion",
		});
		expect(mergeBlocks(null, null)).toBeNull();
	});
});

describe("блок названия с живого Netflix (разведка 5a)", () => {
	it("фильм — текст без <h4>, мини-номер серии без сезона", () => {
		expect(parseTitleBlock(block("Spider-Man: No Way Home"))).toEqual({
			title: "Spider-Man: No Way Home",
		});
		expect(
			parseTitleBlock(
				block(
					"<h4>Cyberpunk: Edgerunners</h4><span>E6</span><span>Everything Hate</span>",
				),
			),
		).toEqual({
			show: "Cyberpunk: Edgerunners",
			episode: 6,
			title: "Everything Hate",
		});
	});
});
