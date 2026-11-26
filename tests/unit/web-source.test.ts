import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Caught } from "../../src/adapters/platforms/web/catcher";
import { createWebSource } from "../../src/adapters/platforms/web/source";
import { contentKey } from "../../src/core/content-key";
import type { Cue } from "../../src/core/cues";
import { parseSubtitleFile } from "../../src/core/formats/parse";
import type { Track } from "../../src/core/ports";
import type { TrackRecord } from "../../src/core/video";

const vtt = (lines: string[]) =>
	`WEBVTT\n\n${lines
		.map(
			(text, i) =>
				`00:${String(1 + i * 4).padStart(2, "0")}.000 --> 00:${String(3 + i * 4).padStart(2, "0")}.000\n${text}\n`,
		)
		.join("\n")}`;

const EN = vtt([
	"lt was a long day.",
	"What are you doing here with them?",
	"I know we haven't made our first arrest.",
	"We have to go to the house now.",
	"It was just so hard for me to say.",
]);
const EN2 = vtt([
	"Another episode begins here.",
	"Where did you put the keys?",
	"They are on the table by the door.",
	"We have to go to the house now.",
	"It was just so hard for me to say.",
]);
const RU = vtt([
	"Это был долгий день.",
	"Что ты здесь делаешь с ними?",
	"Я знаю, что мы ещё никого не арестовали.",
	"Нам нужно сейчас идти домой.",
	"Мне было так трудно это сказать.",
]);

const SITE = "site.test";
const PAGE = "https://site.test/episode/l3";
const TITLE = "Декстер 1 сезон 1 серия смотреть онлайн";

const caught = (name: string, over: Partial<Caught> = {}): Caught => ({
	id: `url:https://p.test/${name}`,
	url: `https://p.test/${name}`,
	label: "",
	srclang: "",
	seenAt: Date.now(),
	...over,
});

function setup(files: Record<string, string>, list: Caught[]) {
	const state = { list, cached: null as TrackRecord | null };
	const store = {
		openVideo: vi.fn(async () => {}),
		getTrack: vi.fn(async () => state.cached),
		putTrack: vi.fn(async (_track: TrackRecord) => {}),
		fixOcr: vi.fn(async (cues: readonly Cue[]) =>
			cues.map((cue) => ({ ...cue, text: cue.text.replace(/^lt /, "It ") })),
		),
	};
	const fetchFrame = vi.fn(async (url: string) => {
		const text = files[url];
		if (text === undefined) throw new Error("404");
		return text;
	});
	const fetchBg = vi.fn(async (url: string) => {
		const text = files[url];
		return text === undefined
			? { ok: false, status: 403, text: "" }
			: { ok: true, status: 200, text };
	});
	let change = () => {};
	const source = createWebSource({
		store,
		list: () => state.list,
		onChange: (cb) => {
			change = cb;
		},
		fetchFrame,
		fetchBg,
		durationMs: () => 20_000,
		meta: () => ({ site: SITE, pageUrl: PAGE, title: TITLE }),
	});
	const tracks: (Track | null)[] = [];
	const missing: (string | undefined)[] = [];
	const resets = vi.fn();
	source.onTrack((track, _id, why) => {
		tracks.push(track);
		missing.push(why);
	});
	source.onReset(resets);
	return {
		source,
		store,
		state,
		tracks,
		missing,
		resets,
		fetchFrame,
		fetchBg,
		change: () => change(),
	};
}

const settle = (ms = 1000) => vi.advanceTimersByTimeAsync(ms);
const keyOf = (text: string) =>
	`web:${contentKey(parseSubtitleFile(text)?.cues ?? [])}`;

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("createWebSource", () => {
	it("английская и русская: одна дорожка, ключ по тексту, чистка OCR, запись видео", async () => {
		const t = setup(
			{ "https://p.test/en.vtt": EN, "https://p.test/ru.vtt": RU },
			[caught("en.vtt"), caught("ru.vtt")],
		);
		t.source.setActive(true);
		await settle();
		expect(t.tracks).toHaveLength(1);
		const track = t.tracks[0] as Track;
		expect(track.videoKey).toBe(keyOf(EN));
		expect(track.trackKey).toBe(`${keyOf(EN)}:en.human`);
		expect(track.cues[0]?.text).toBe("It was a long day.");
		expect(t.store.fixOcr).toHaveBeenCalledTimes(1);
		expect(t.store.putTrack).toHaveBeenCalledTimes(1);
		expect(t.store.putTrack.mock.calls[0]?.[0]).toMatchObject({
			key: `${keyOf(EN)}:en.human`,
			lang: "en",
			kind: "human",
		});
		expect(t.store.openVideo).toHaveBeenCalledWith(
			expect.objectContaining({
				platform: "web",
				videoId: keyOf(EN).slice("web:".length),
				show: "Декстер",
				season: 1,
				episode: 1,
				site: SITE,
				pageUrl: PAGE,
				durationMs: 20_000,
			}),
		);
		expect(t.source.videoId.value).toBe(keyOf(EN).slice("web:".length));
	});

	it("дорожка в кэше: реплики из записи, чистка и запись не зовутся", async () => {
		const t = setup({ "https://p.test/en.vtt": EN }, [caught("en.vtt")]);
		const cached: Cue[] = [
			{ id: "0", startMs: 1000, endMs: 3000, text: "From cache." },
		];
		t.state.cached = {
			key: `${keyOf(EN)}:en.human`,
			videoKey: keyOf(EN),
			trackId: "en.human",
			lang: "en",
			kind: "human",
			cues: cached,
			fetchedAt: 1,
		};
		t.source.setActive(true);
		await settle();
		expect(t.tracks).toHaveLength(1);
		expect(t.tracks[0]?.cues).toEqual(cached);
		expect(t.store.fixOcr).not.toHaveBeenCalled();
		expect(t.store.putTrack).not.toHaveBeenCalled();
	});

	it("фон получил 403, кадр — файл: дорожка есть", async () => {
		const t = setup({ "https://p.test/en.vtt": EN }, [caught("en.vtt")]);
		t.fetchBg.mockResolvedValue({ ok: false, status: 403, text: "" });
		t.source.setActive(true);
		await settle();
		expect(t.tracks).toHaveLength(1);
	});

	it("кадр не смог (CORS), фон смог: дорожка есть", async () => {
		const t = setup({ "https://p.test/en.vtt": EN }, [caught("en.vtt")]);
		t.fetchFrame.mockRejectedValue(new Error("CORS"));
		t.source.setActive(true);
		await settle();
		expect(t.tracks).toHaveLength(1);
	});

	it("оба пути не вышли: реплики читаются у плеера", async () => {
		const cues = parseSubtitleFile(EN)?.cues ?? [];
		const t = setup({}, [
			caught("x", { label: "English", read: async () => cues }),
		]);
		t.source.setActive(true);
		await settle();
		expect(t.tracks).toHaveLength(1);
		expect(t.tracks[0]?.videoKey).toBe(keyOf(EN));
	});

	it("английской нет — через 8 с один раз «субтитров нет»", async () => {
		const t = setup({ "https://p.test/ru.vtt": RU }, [caught("ru.vtt")]);
		t.source.setActive(true);
		await settle(7000);
		expect(t.tracks).toEqual([]);
		await settle(2000);
		expect(t.tracks).toEqual([null]);
		expect(t.missing).toEqual(["none"]);
		await settle(20_000);
		expect(t.tracks).toHaveLength(1);
	});

	it("SDH пришла раньше Full: сброс, затем Full", async () => {
		const t = setup(
			{ "https://p.test/sdh.vtt": EN, "https://p.test/full.vtt": EN2 },
			[caught("sdh.vtt", { label: "(English) SDH" })],
		);
		t.source.setActive(true);
		await settle();
		expect(t.tracks).toHaveLength(1);
		expect(t.tracks[0]?.videoKey).toBe(keyOf(EN));
		expect(t.tracks[0]?.trackKey.endsWith(":en.cc")).toBe(true);
		t.state.list = [
			...t.state.list,
			caught("full.vtt", { label: "(English) Full" }),
		];
		t.change();
		await settle();
		expect(t.resets).toHaveBeenCalledTimes(1);
		expect(t.tracks).toHaveLength(2);
		expect(t.tracks[1]?.videoKey).toBe(keyOf(EN2));
		expect(t.tracks[1]?.trackKey.endsWith(":en.human")).toBe(true);
	});

	it("выключенный знает ключ видео, но ядру не отдаёт и в БД не пишет; повторное включение пересылает дорожку", async () => {
		const t = setup({ "https://p.test/en.vtt": EN }, [caught("en.vtt")]);
		await settle(20_000);
		// Ключ нужен клавише E: временное включение держится на нём (п. 224).
		expect(`web:${t.source.videoId.value}`).toBe(keyOf(EN));
		expect(t.tracks).toEqual([]);
		expect(t.store.openVideo).not.toHaveBeenCalled();
		expect(t.store.putTrack).not.toHaveBeenCalled();
		t.source.setActive(true);
		await settle();
		expect(t.tracks).toHaveLength(1);
		expect(t.store.openVideo).toHaveBeenCalledTimes(1);
		t.source.setActive(false);
		t.source.setActive(true);
		expect(t.tracks).toHaveLength(2);
		expect(t.tracks[1]).toEqual(t.tracks[0]);
		expect(t.fetchFrame).toHaveBeenCalledTimes(1);
	});

	it("выключенный источник дорожку не отдаёт, пока его не включат", async () => {
		const t = setup({ "https://p.test/en.vtt": EN }, [caught("en.vtt")]);
		t.source.setActive(true);
		t.source.setActive(false);
		await settle();
		expect(t.tracks).toEqual([]);
		t.source.setActive(true);
		await settle(0);
		expect(t.tracks).toHaveLength(1);
	});

	it("смена видео: сброс, новый файл — новая дорожка", async () => {
		const t = setup(
			{ "https://p.test/en.vtt": EN, "https://p.test/en2.vtt": EN2 },
			[caught("en.vtt")],
		);
		t.source.setActive(true);
		await settle();
		await settle(20_000);
		t.state.list = [...t.state.list, caught("en2.vtt")];
		t.source.videoChanged();
		expect(t.resets).toHaveBeenCalledTimes(1);
		expect(t.source.videoId.value).toBeNull();
		await settle();
		expect(t.tracks).toHaveLength(2);
		expect(t.tracks[1]?.videoKey).toBe(keyOf(EN2));
	});

	it("смена видео без новых файлов: через 8 с прежняя дорожка, тот же ключ", async () => {
		const t = setup({ "https://p.test/en.vtt": EN }, [caught("en.vtt")]);
		t.source.setActive(true);
		await settle();
		await settle(20_000);
		t.source.videoChanged();
		await settle(3000);
		expect(t.tracks).toHaveLength(1);
		await settle(6000);
		expect(t.tracks).toHaveLength(2);
		expect(t.tracks[1]?.videoKey).toBe(keyOf(EN));
		expect(t.resets).toHaveBeenCalledTimes(1);
	});
	it("loadedCues — реплики всех загруженных дорожек, кроме устаревших", async () => {
		const t = setup(
			{ "https://p.test/en.vtt": EN, "https://p.test/ru.vtt": RU },
			[caught("en.vtt"), caught("ru.vtt")],
		);
		t.source.setActive(true);
		await settle();
		const texts = t.source.loadedCues().map((cues) => cues[0]?.text);
		expect(texts.sort()).toEqual([
			"lt was a long day.",
			"Это был долгий день.",
		]);
		await settle(20_000);
		t.source.videoChanged();
		expect(t.source.loadedCues()).toEqual([]);
	});
});
