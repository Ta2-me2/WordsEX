import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Caught } from "../../src/adapters/platforms/web/catcher";
import {
	createPinStore,
	PINS_KEY,
	type Pin,
	pinKey,
} from "../../src/adapters/platforms/web/pins";
import { createWebSource } from "../../src/adapters/platforms/web/source";
import { contentKey } from "../../src/core/content-key";
import type { Cue } from "../../src/core/cues";
import { parseSubtitleFile } from "../../src/core/formats/parse";
import type { LangCode } from "../../src/core/languages";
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

function setup(
	files: Record<string, string>,
	list: Caught[],
	options: {
		pins?: Record<string, Pin>;
		durationMs?: number;
		learning?: readonly LangCode[] | null;
		/** Сколько идёт ответ `storage.local`, мс. */
		storageMs?: number;
	} = {},
) {
	const state = {
		list,
		learning:
			options.learning === undefined
				? (["en"] as readonly LangCode[] | null)
				: options.learning,
		cached: null as TrackRecord | null,
		records: new Map<string, TrackRecord>(),
		durationMs: options.durationMs ?? 20_000,
	};
	// `storage.local` в памяти: там лежат привязки страниц (Л5).
	const area: Record<string, unknown> = { [PINS_KEY]: options.pins ?? {} };
	const answer = <T>(value: T) =>
		options.storageMs
			? new Promise<T>((done) => setTimeout(done, options.storageMs, value))
			: Promise.resolve(value);
	const pins = createPinStore({
		get: (key) => answer({ [key]: area[key] }),
		set: (values) => {
			Object.assign(area, values);
			return answer(undefined);
		},
	});
	const store = {
		openVideo: vi.fn(async () => {}),
		setVideoOffset: vi.fn(async (_key: string, _ms: number) => {}),
		getTrack: vi.fn(
			async (key: string) => state.records.get(key) ?? state.cached,
		),
		putTrack: vi.fn(async (track: TrackRecord) => {
			state.records.set(track.key, track);
		}),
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
		durationMs: () => state.durationMs,
		meta: () => ({ site: SITE, pageUrl: PAGE, title: TITLE }),
		pins,
		learning: () => state.learning,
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
		pins: () => area[PINS_KEY] as Record<string, Pin>,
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
	it("выключен: «нет субтитров», потом дорожка загрузилась — включение отдаёт её (п. 247)", async () => {
		const t = setup({ "https://p.test/en.vtt": EN }, []);
		await settle(9000);
		t.state.list = [caught("en.vtt")];
		t.change();
		await settle();
		expect(t.tracks).toEqual([]);
		t.source.setActive(true);
		await settle();
		expect(t.tracks.at(-1)?.videoKey).toBe(keyOf(EN));
	});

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

// ───────────────────────── Этап Л5: выбор дорожки, свой файл, сдвиг ─────────────────────────

const SRT = `1
00:00:01,000 --> 00:00:03,000
lt is my own file.

2
00:00:05,000 --> 00:00:07,000
Where were you last night?

3
00:00:09,000 --> 00:00:11,000
I was at home with my brother.
`;
const KEY = pinKey(SITE, PAGE, 20_000) as string;
const hashOf = (text: string) => keyOf(text).slice("web:".length);
const fileTrack = (cues: Cue[]): TrackRecord => ({
	key: `${keyOf(SRT)}:en.file`,
	videoKey: keyOf(SRT),
	trackId: "en.file",
	lang: "en",
	kind: "file",
	cues,
	fetchedAt: 1,
});

describe("createWebSource: Л5", () => {
	it("выбранная в панели дорожка (русская) вместо автовыбора", async () => {
		const t = setup(
			{ "https://p.test/en.vtt": EN, "https://p.test/ru.vtt": RU },
			[caught("en.vtt"), caught("ru.vtt")],
			{ pins: { [KEY]: { pick: hashOf(RU), at: 1 } } },
		);
		t.source.setActive(true);
		await settle();
		expect(t.tracks).toHaveLength(1);
		expect(t.tracks[0]?.videoKey).toBe(keyOf(RU));
		expect(t.source.panel.value).toMatchObject({
			mode: "pick",
			current: hashOf(RU),
		});
	});

	it("выбранной ещё нет — автовыбор до конца ожидания не показываем", async () => {
		const t = setup(
			{ "https://p.test/en.vtt": EN, "https://p.test/ru.vtt": RU },
			[caught("en.vtt")],
			{ pins: { [KEY]: { pick: hashOf(RU), at: 1 } } },
		);
		t.source.setActive(true);
		await settle(3000);
		expect(t.tracks).toEqual([]);
		t.state.list = [...t.state.list, caught("ru.vtt")];
		t.change();
		await settle();
		expect(t.tracks).toHaveLength(1);
		expect(t.tracks[0]?.videoKey).toBe(keyOf(RU));
	});

	it("выбранной нет и после ожидания — автовыбор", async () => {
		const t = setup({ "https://p.test/en.vtt": EN }, [caught("en.vtt")], {
			pins: { [KEY]: { pick: hashOf(RU), at: 1 } },
		});
		t.source.setActive(true);
		await settle(9000);
		expect(t.tracks).toHaveLength(1);
		expect(t.tracks[0]?.videoKey).toBe(keyOf(EN));
	});

	it("свой файл без пойманных дорожек: en.file, чистка OCR, привязка", async () => {
		const t = setup({}, []);
		t.source.setActive(true);
		await settle();
		const got = await t.source.useFile("ep.srt", SRT);
		expect(got).toEqual({ ok: true, cues: 3 });
		expect(t.store.putTrack).toHaveBeenCalledTimes(1);
		expect(t.store.putTrack.mock.calls[0]?.[0]).toMatchObject({
			key: `${keyOf(SRT)}:en.file`,
			trackId: "en.file",
			kind: "file",
			lang: "en",
		});
		const track = t.tracks.at(-1) as Track;
		expect(track.trackKey).toBe(`${keyOf(SRT)}:en.file`);
		expect(track.cues[0]?.text).toBe("It is my own file.");
		expect(t.source.videoId.value).toBe(hashOf(SRT));
		expect(t.pins()[KEY]).toMatchObject({
			file: { hash: hashOf(SRT), name: "ep.srt", cues: 3 },
		});
		expect(t.source.panel.value).toMatchObject({
			mode: "file",
			current: hashOf(SRT),
			file: { name: "ep.srt", cues: 3 },
		});
	});

	it("после перезагрузки файл из привязки и кэша, без ожидания 8 с", async () => {
		const cues = parseSubtitleFile(SRT)?.cues ?? [];
		const t = setup({}, [], {
			pins: {
				[KEY]: {
					file: { hash: hashOf(SRT), name: "ep.srt", cues: 3 },
					offsetMs: 1500,
					at: 1,
				},
			},
		});
		t.state.records.set(fileTrack(cues).key, fileTrack(cues));
		t.source.setActive(true);
		await settle(1000);
		expect(t.tracks).toHaveLength(1);
		expect(t.tracks[0]?.trackKey).toBe(`${keyOf(SRT)}:en.file`);
		expect(t.source.offset.value).toBe(1500);
		expect(t.store.putTrack).not.toHaveBeenCalled();
	});

	it("файл в привязке, а записи нет — файл забыт, «субтитров нет»", async () => {
		const t = setup({}, [], {
			pins: {
				[KEY]: { file: { hash: hashOf(SRT), name: "ep.srt", cues: 3 }, at: 1 },
			},
		});
		t.source.setActive(true);
		await settle(9000);
		expect(t.tracks).toEqual([null]);
		expect(t.missing).toEqual(["none"]);
		expect(t.pins()[KEY]).toBeUndefined();
	});

	it("файл: длина видео неизвестна — no-video; не субтитры — not-subtitles", async () => {
		const t = setup({}, [], { durationMs: 0 });
		expect(await t.source.useFile("ep.srt", SRT)).toEqual({
			ok: false,
			error: "no-video",
		});
		t.state.durationMs = 20_000;
		expect(await t.source.useFile("a.txt", "просто текст")).toEqual({
			ok: false,
			error: "not-subtitles",
		});
		expect(t.store.putTrack).not.toHaveBeenCalled();
	});

	it("сдвиг: сигнал, привязка, панель; выбор дорожки сдвиг сбрасывает", async () => {
		const t = setup({ "https://p.test/en.vtt": EN }, [caught("en.vtt")]);
		t.source.setActive(true);
		await settle();
		await t.source.setOffset(1234);
		expect(t.source.offset.value).toBe(1234);
		expect(t.pins()[KEY]).toMatchObject({ offsetMs: 1234 });
		expect(t.source.panel.value?.offsetMs).toBe(1234);
		await t.source.setOffset(10_000_000);
		expect(t.source.offset.value).toBe(600_000);
		await t.source.pick(null);
		expect(t.source.offset.value).toBe(0);
		expect(t.pins()[KEY]).toBeUndefined();
	});

	// Решение заново (через 500 мс после смены языков или новой дорожки) читает привязку, а клик по
	// сдвигу в неё ещё не записан: прочитанное старее клика.
	it.each([
		["клик до чтения привязки", 495],
		["клик во время чтения", 510],
	])("сдвиг не откатывается решением: %s", async (_name, clickAt) => {
		const t = setup({ "https://p.test/en.vtt": EN }, [caught("en.vtt")], {
			storageMs: 20,
		});
		t.source.setActive(true);
		await settle();
		t.source.languagesChanged();
		await settle(clickAt);
		void t.source.setOffset(500);
		await settle();
		expect(t.source.offset.value).toBe(500);
		expect(t.source.panel.value?.offsetMs).toBe(500);
		expect(t.pins()[KEY]).toMatchObject({ offsetMs: 500 });
	});

	it("«Auto» после файла: снова автовыбранная английская, со сбросом", async () => {
		const t = setup({ "https://p.test/en.vtt": EN }, [caught("en.vtt")]);
		t.source.setActive(true);
		await settle();
		await t.source.useFile("ep.srt", SRT);
		expect(t.tracks.at(-1)?.trackKey).toBe(`${keyOf(SRT)}:en.file`);
		const resets = t.resets.mock.calls.length;
		await t.source.pick(null);
		expect(t.tracks.at(-1)?.videoKey).toBe(keyOf(EN));
		expect(t.resets.mock.calls.length).toBe(resets + 1);
		expect(t.source.panel.value?.mode).toBe("auto");
	});

	it("убрали файл, а английской нет — сброс и «субтитров нет»", async () => {
		const t = setup({}, []);
		t.source.setActive(true);
		await settle(9000);
		expect(t.tracks).toEqual([null]);
		await t.source.useFile("ep.srt", SRT);
		expect(t.tracks).toHaveLength(2);
		await t.source.clearFile();
		expect(t.resets).toHaveBeenCalledTimes(1);
		expect(t.tracks.at(-1)).toBeNull();
		expect(t.source.videoId.value).toBeNull();
		expect(t.source.panel.value).toMatchObject({ mode: "auto", current: null });
	});

	it("панель: дорожки, режим, показанная, готовность", async () => {
		const t = setup(
			{ "https://p.test/en.vtt": EN, "https://p.test/ru.vtt": RU },
			[caught("en.vtt", { label: "English" }), caught("ru.vtt")],
		);
		t.source.setActive(true);
		await settle();
		expect(t.source.panel.value).toMatchObject({
			mode: "auto",
			current: hashOf(EN),
			file: null,
			offsetMs: 0,
			ready: true,
		});
		expect(t.source.panel.value?.tracks.map((r) => r.label)).toEqual([
			"English",
			"ru.vtt",
		]);
	});

	it("смена видео сбрасывает сдвиг и показанную дорожку", async () => {
		const t = setup({ "https://p.test/en.vtt": EN }, [caught("en.vtt")]);
		t.source.setActive(true);
		await settle();
		await t.source.setOffset(2000);
		t.source.videoChanged();
		expect(t.source.offset.value).toBe(0);
		expect(t.source.panel.value?.current).toBeNull();
	});
});

describe("createWebSource: Л6", () => {
	it("доставка пишет сдвиг в запись видео: без привязки — 0", async () => {
		const t = setup({ "https://p.test/en.vtt": EN }, [caught("en.vtt")]);
		t.source.setActive(true);
		await settle();
		expect(t.store.setVideoOffset).toHaveBeenCalledWith(keyOf(EN), 0);
	});

	it("сдвиг из привязки уходит в запись видео при доставке", async () => {
		const t = setup({ "https://p.test/en.vtt": EN }, [caught("en.vtt")], {
			pins: { [KEY]: { pick: hashOf(EN), offsetMs: 1234, at: 1 } },
		});
		t.source.setActive(true);
		await settle();
		expect(t.store.setVideoOffset).toHaveBeenCalledWith(keyOf(EN), 1234);
	});

	it("setOffset после доставки — в запись показанного видео", async () => {
		const t = setup({ "https://p.test/en.vtt": EN }, [caught("en.vtt")]);
		t.source.setActive(true);
		await settle();
		await t.source.setOffset(500);
		expect(t.store.setVideoOffset).toHaveBeenLastCalledWith(keyOf(EN), 500);
	});

	it("setOffset до доставки — записи видео не трогаем", async () => {
		const t = setup({}, []);
		await t.source.setOffset(500);
		expect(t.store.setVideoOffset).not.toHaveBeenCalled();
	});
});

// Я2b-2: язык дорожки сайта — по изучаемым языкам (F17).
const DE = vtt([
	"Das war ein langer Tag.",
	"Was machst du hier mit ihnen?",
	"Ich weiß, wir haben noch keinen verhaftet.",
	"Wir müssen jetzt nach Hause gehen.",
	"Es war so schwer für mich, das zu sagen.",
]);
const DE_SRT = `1
00:00:01,000 --> 00:00:03,000
Das ist meine eigene Datei.

2
00:00:05,000 --> 00:00:07,000
Wo warst du gestern Abend?

3
00:00:09,000 --> 00:00:11,000
Ich habe dich nicht gesehen.
`;

describe("createWebSource: Я2b-2", () => {
	it("изучаемые de и en: немецкая дорожка, ключ de.human, язык в записи", async () => {
		const t = setup(
			{ "https://p.test/en.vtt": EN, "https://p.test/de.vtt": DE },
			[caught("en.vtt"), caught("de.vtt")],
			{ learning: ["de", "en"] },
		);
		t.source.setActive(true);
		await settle();
		expect(t.tracks.at(-1)?.trackKey).toBe(`${keyOf(DE)}:de.human`);
		expect(t.store.putTrack.mock.calls.at(-1)?.[0]).toMatchObject({
			trackId: "de.human",
			lang: "de",
		});
	});

	it("изучаем только английский: немецкая — «не ваш язык», берётся английская", async () => {
		const t = setup(
			{ "https://p.test/en.vtt": EN, "https://p.test/de.vtt": DE },
			[caught("de.vtt"), caught("en.vtt")],
		);
		t.source.setActive(true);
		await settle();
		expect(t.tracks.at(-1)?.trackKey).toBe(`${keyOf(EN)}:en.human`);
		expect(
			t.source.panel.value?.tracks.map((row) => [row.lang, row.reject]),
		).toEqual([
			["de", "not-mine"],
			["en", null],
		]);
	});

	it("изучаемые ещё не прочитаны — дорожку не выбираем; прочитали — выбираем", async () => {
		const t = setup({ "https://p.test/de.vtt": DE }, [caught("de.vtt")], {
			learning: null,
		});
		t.source.setActive(true);
		await settle(9000);
		expect(t.tracks).toEqual([]);
		t.state.learning = ["de"];
		t.source.languagesChanged();
		await settle();
		expect(t.tracks.at(-1)?.trackKey).toBe(`${keyOf(DE)}:de.human`);
	});

	it("сменили изучаемые — дорожка на новом языке, со сбросом", async () => {
		const t = setup(
			{ "https://p.test/en.vtt": EN, "https://p.test/de.vtt": DE },
			[caught("en.vtt"), caught("de.vtt")],
		);
		t.source.setActive(true);
		await settle();
		expect(t.tracks.at(-1)?.trackKey).toBe(`${keyOf(EN)}:en.human`);
		t.state.learning = ["de"];
		t.source.languagesChanged();
		await settle();
		expect(t.resets).toHaveBeenCalled();
		expect(t.tracks.at(-1)?.trackKey).toBe(`${keyOf(DE)}:de.human`);
	});

	it("свой файл на немецком — de.file, язык в привязке; после перезагрузки — тот же ключ", async () => {
		const t = setup({}, [], { learning: ["de", "en"] });
		t.source.setActive(true);
		await settle();
		expect(await t.source.useFile("ep.srt", DE_SRT)).toEqual({
			ok: true,
			cues: 3,
		});
		expect(t.tracks.at(-1)?.trackKey).toBe(`${keyOf(DE_SRT)}:de.file`);
		const pins = t.pins();
		expect(Object.values(pins)[0]).toMatchObject({
			file: { name: "ep.srt", lang: "de" },
		});

		const again = setup({}, [], { learning: ["de", "en"], pins });
		for (const [key, record] of t.state.records)
			again.state.records.set(key, record);
		again.source.setActive(true);
		await settle();
		expect(again.tracks.at(-1)?.trackKey).toBe(`${keyOf(DE_SRT)}:de.file`);
	});

	it("привязка файла до Я2b-2 (без языка) — en.file, как раньше", async () => {
		const cues = parseSubtitleFile(SRT)?.cues ?? [];
		const t = setup({}, [], {
			pins: {
				[KEY]: { file: { hash: hashOf(SRT), name: "ep.srt", cues: 3 }, at: 1 },
			},
		});
		t.state.records.set(`${keyOf(SRT)}:en.file`, {
			key: `${keyOf(SRT)}:en.file`,
			videoKey: keyOf(SRT),
			trackId: "en.file",
			lang: "en",
			kind: "file",
			cues,
			fetchedAt: 1,
		});
		t.source.setActive(true);
		await settle();
		expect(t.tracks.at(-1)?.trackKey).toBe(`${keyOf(SRT)}:en.file`);
	});
});
