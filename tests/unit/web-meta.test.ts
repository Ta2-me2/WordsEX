import { describe, expect, it } from "vitest";
import { webMeta } from "../../src/adapters/platforms/web/meta";

const HOST = "site.test";
const URL = "https://site.test/watch/1";

describe("webMeta: серия в заголовке", () => {
	it("«1 сезон 1 серия»", () => {
		expect(
			webMeta("Декстер 1 сезон 1 серия смотреть онлайн", URL, HOST),
		).toEqual({ title: "", show: "Декстер", season: 1, episode: 1 });
	});

	it("слова «смотреть сериал» в начале срезаются", () => {
		expect(
			webMeta("Смотреть сериал Декстер 2 сезон 5 серия онлайн", URL, HOST),
		).toEqual({ title: "", show: "Декстер", season: 2, episode: 5 });
	});

	it("«сезон 3, серия 4»", () => {
		expect(webMeta("Декстер сезон 3, серия 4", URL, HOST)).toEqual({
			title: "",
			show: "Декстер",
			season: 3,
			episode: 4,
		});
	});

	it("S01E02 и хвост сайта", () => {
		expect(
			webMeta("Dexter S01E02 - watch online | FooSite", URL, HOST),
		).toEqual({ title: "", show: "Dexter", season: 1, episode: 2 });
	});

	it("Season 1 Episode 3", () => {
		expect(webMeta("Dexter Season 1 Episode 3", URL, HOST)).toEqual({
			title: "",
			show: "Dexter",
			season: 1,
			episode: 3,
		});
	});

	it("1x04", () => {
		expect(webMeta("Dexter 1x04", URL, HOST)).toEqual({
			title: "",
			show: "Dexter",
			season: 1,
			episode: 4,
		});
	});
});

describe("webMeta: фильм", () => {
	it("хвост «смотреть онлайн…» и год в скобках срезаются", () => {
		expect(
			webMeta(
				"Мачо и ботан (2012) смотреть онлайн бесплатно в хорошем качестве",
				URL,
				HOST,
			),
		).toEqual({ title: "Мачо и ботан" });
	});

	it("имя сайта после тире срезается", () => {
		expect(webMeta("Бойцовский клуб — kinogo", URL, HOST)).toEqual({
			title: "Бойцовский клуб",
		});
	});

	it("число в названии не путается с 1x01", () => {
		expect(webMeta("1917 (2019)", URL, HOST)).toEqual({ title: "1917" });
	});

	it("пустой заголовок — хост", () => {
		expect(webMeta("", URL, HOST)).toEqual({ title: HOST });
	});
});

describe("webMeta: номер в адресе", () => {
	it("dexterfan: 1-season-1-seriya1", () => {
		expect(
			webMeta(
				"Декстер онлайн",
				"https://dexterfan.me/episodes/1-season-1-seriya1/",
				"dexterfan.me",
			),
		).toEqual({ title: "", show: "Декстер", season: 1, episode: 1 });
	});

	it("s02e07 в пути", () => {
		expect(
			webMeta("Show", "https://site.test/watch/show-s02e07.html", HOST),
		).toEqual({ title: "", show: "Show", season: 2, episode: 7 });
	});

	it("«N-season-M-seriya»: сезон, потом серия", () => {
		expect(
			webMeta("Show", "https://site.test/2-season-5-seriya/", HOST),
		).toEqual({ title: "", show: "Show", season: 2, episode: 5 });
	});

	it("номера нет нигде — просто название", () => {
		expect(webMeta("Show", "https://site.test/watch/42", HOST)).toEqual({
			title: "Show",
		});
	});
});
