import { describe, expect, it, vi } from "vitest";
import {
	BRIDGE,
	type CommonMessage,
} from "../../src/adapters/platforms/bridge";
import { createCachedSource } from "../../src/adapters/platforms/cache";
import type { AsrWord } from "../../src/core/asr";
import type { Cue } from "../../src/core/cues";
import type { Track, VideoStore } from "../../src/core/ports";
import type { TrackRecord } from "../../src/core/video";

const cues: Cue[] = [{ id: "0", startMs: 1000, endMs: 2000, text: "Hi." }];
const record: TrackRecord = {
	key: "youtube:abc:en.human",
	videoKey: "youtube:abc",
	trackId: "en.human",
	lang: "en",
	kind: "human",
	cues,
	fetchedAt: 1,
};

// Автосубтитры: фраза — диапазон слов, рядом лежит поток слов (этап 11).
const words: AsrWord[] = [
	{ text: "Hi", startMs: 1000, endMs: 1300 },
	{ text: "there.", startMs: 1300, endMs: 2000 },
];
const asrCues: Cue[] = [
	{ id: "0-1", startMs: 1000, endMs: 2000, text: "Hi there." },
];
const asrRecord: TrackRecord = {
	key: "youtube:abc:en.asr",
	videoKey: "youtube:abc",
	trackId: "en.asr",
	lang: "en",
	kind: "asr",
	cues: asrCues,
	words,
	fetchedAt: 77,
};
const asrTrack: Track = {
	videoKey: "youtube:abc",
	trackKey: "youtube:abc:en.asr",
	cues: asrCues,
	words,
};

function setup(store: Partial<VideoStore> = {}) {
	let receive: (msg: unknown) => void = () => {};
	const posted: CommonMessage[] = [];
	const tracks: [Track | null, string][] = [];
	const missing: (string | undefined)[] = [];
	const full: VideoStore = {
		openVideo: vi.fn(async () => {}),
		getTrack: vi.fn(async () => null),
		putTrack: vi.fn(async () => {}),
		...store,
	};
	const source = createCachedSource<{ json: Cue[] }>({
		platform: "youtube",
		store: full,
		parse: (msg) =>
			msg.trackId.endsWith(".asr")
				? { cues: msg.json, words }
				: { cues: msg.json },
		onMessage: (cb) => {
			receive = cb as (msg: unknown) => void;
		},
		post: (msg) => posted.push(msg),
		now: () => 77,
	});
	source.onTrack((track, videoId, why) => {
		tracks.push([track, videoId]);
		missing.push(why);
	});
	const send = (msg: object) => receive({ source: BRIDGE, ...msg });
	const settle = () => new Promise((r) => setTimeout(r, 0));
	return { store: full, posted, tracks, missing, send, settle, source };
}

describe("createCachedSource", () => {
	it("попадание: have hit:true и фразы из кэша, с ключами", async () => {
		const t = setup({ getTrack: vi.fn(async () => record) });
		t.send({
			type: "want",
			videoId: "abc",
			trackId: "en.human",
			durationMs: 0,
		});
		await t.settle();
		expect(t.store.getTrack).toHaveBeenCalledWith("youtube:abc:en.human");
		expect(t.posted).toEqual([
			{
				source: BRIDGE,
				type: "have",
				videoId: "abc",
				trackId: "en.human",
				hit: true,
			},
		]);
		expect(t.tracks).toEqual([
			[
				{ videoKey: "youtube:abc", trackKey: "youtube:abc:en.human", cues },
				"abc",
			],
		]);
	});

	it("промах: have hit:false, потом track — разбор, запись в кэш и фразы", async () => {
		const t = setup();
		t.send({
			type: "want",
			videoId: "abc",
			trackId: "en.human",
			durationMs: 0,
		});
		await t.settle();
		expect(t.posted.at(-1)).toMatchObject({ type: "have", hit: false });
		expect(t.tracks).toEqual([]);

		t.send({ type: "track", videoId: "abc", trackId: "en.human", json: cues });
		expect(t.store.putTrack).toHaveBeenCalledWith({ ...record, fetchedAt: 77 });
		expect(t.tracks).toEqual([
			[
				{ videoKey: "youtube:abc", trackKey: "youtube:abc:en.human", cues },
				"abc",
			],
		]);
	});

	it("автосубтитры: поток слов пишется в кэш и уходит с дорожкой", () => {
		const t = setup();
		t.send({ type: "track", videoId: "abc", trackId: "en.asr", json: asrCues });
		expect(t.store.putTrack).toHaveBeenCalledWith(asrRecord);
		expect(t.tracks).toEqual([[asrTrack, "abc"]]);
	});

	it("автосубтитры из кэша — с потоком слов", async () => {
		const t = setup({ getTrack: vi.fn(async () => asrRecord) });
		t.send({ type: "want", videoId: "abc", trackId: "en.asr", durationMs: 0 });
		await t.settle();
		expect(t.tracks).toEqual([[asrTrack, "abc"]]);
	});

	it("пустая дорожка — null и в кэш не пишется", () => {
		const t = setup();
		t.send({ type: "track", videoId: "abc", trackId: "en.human", json: [] });
		expect(t.store.putTrack).not.toHaveBeenCalled();
		expect(t.tracks).toEqual([[null, "abc"]]);
	});

	it("хранилище сломано — промах, а не тишина", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const t = setup({
			getTrack: vi.fn(async () => {
				throw new Error("нет фона");
			}),
		});
		t.send({
			type: "want",
			videoId: "abc",
			trackId: "en.human",
			durationMs: 0,
		});
		await t.settle();
		expect(t.posted).toEqual([
			{
				source: BRIDGE,
				type: "have",
				videoId: "abc",
				trackId: "en.human",
				hit: false,
			},
		]);
		warn.mockRestore();
	});

	it("ответ кэша после смены видео выбрасывается", async () => {
		let release: (r: TrackRecord) => void = () => {};
		const t = setup({
			getTrack: vi.fn(
				() =>
					new Promise<TrackRecord>((r) => {
						release = r;
					}),
			),
		});
		t.send({
			type: "want",
			videoId: "abc",
			trackId: "en.human",
			durationMs: 0,
		});
		t.send({ type: "reset" });
		release(record);
		await t.settle();
		expect(t.posted).toEqual([]);
		expect(t.tracks).toEqual([]);
	});

	it("video — запись в videos; no-track — null", () => {
		const t = setup();
		const meta = {
			platform: "youtube",
			videoId: "abc",
			title: "T",
			durationMs: 1,
		};
		t.send({ type: "video", meta });
		t.send({ type: "no-track", videoId: "abc" });
		expect(t.store.openVideo).toHaveBeenCalledWith(meta);
		expect(t.tracks).toEqual([[null, "abc"]]);
	});

	it("no-track: причина «none» по умолчанию, «broken» — из сообщения", () => {
		const t = setup();
		t.send({ type: "no-track", videoId: "abc" });
		t.send({ type: "no-track", videoId: "abc", reason: "broken" });
		expect(t.missing).toEqual(["none", "broken"]);
	});

	it("reset и power идут как раньше", () => {
		const t = setup();
		const reset = vi.fn();
		t.source.onReset(reset);
		t.send({ type: "reset" });
		t.source.setActive(true);
		expect(reset).toHaveBeenCalledOnce();
		expect(t.posted).toEqual([{ source: BRIDGE, type: "power", on: true }]);
	});
});

describe("кэш не покрывает видео", () => {
	it("дорожка трейлера в кэше — промах, MAIN скачает и перезапишет", async () => {
		const t = setup({ getTrack: vi.fn(async () => record) });
		// Последняя реплика на 2-й секунде, видео — 28 минут.
		t.send({
			type: "want",
			videoId: "abc",
			trackId: "en.human",
			durationMs: 1_680_000,
		});
		await t.settle();
		expect(t.posted.at(-1)).toMatchObject({ type: "have", hit: false });
		expect(t.tracks).toEqual([]);
	});

	it("покрывает — попадание", async () => {
		const t = setup({ getTrack: vi.fn(async () => record) });
		t.send({
			type: "want",
			videoId: "abc",
			trackId: "en.human",
			durationMs: 3000,
		});
		await t.settle();
		expect(t.posted.at(-1)).toMatchObject({ type: "have", hit: true });
	});
});
