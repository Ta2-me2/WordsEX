import { type ReadonlySignal, signal } from "@preact/signals";
import { contentKey } from "../../../core/content-key";
import type { Cue } from "../../../core/cues";
import {
	type ParsedSubtitles,
	parseSubtitleFile,
} from "../../../core/formats/parse";
import type {
	CueFixer,
	MissingTrack,
	SubtitleSource,
	Track,
	VideoStore,
} from "../../../core/ports";
import {
	trackIdOf,
	trackKey,
	type VideoMeta,
	videoKey,
} from "../../../core/video";
import type { Caught } from "./catcher";
import type { FetchText } from "./messages";
import { webMeta } from "./meta";
import { chooseWebTrack, type LoadedTrack } from "./tracks";

// Источник субтитров «любого сайта» (этап Л3, SPEC F15, DECISIONS п. 204–206, 210–211, 215):
// качает пойманные дорожки, выбирает английскую и отдаёт ядру. Ключ видео — по тексту реплик, а не
// по адресу. Выключенный качает и выбирает дорожку, чтобы знать ключ видео (на нём держится
// временное включение клавишей E), но ядру её не отдаёт и в БД ничего не пишет (DECISIONS п. 224).

const MAX_FILES = 20;

export interface WebSourceDeps {
	store: VideoStore & CueFixer;
	/** Пойманные дорожки главного видео сейчас. */
	list: () => Caught[];
	/** Что-то могло появиться: звать `load` для новых. */
	onChange: (cb: () => void) => void;
	/** Файл из кадра: текст или исключение. */
	fetchFrame: (url: string) => Promise<string>;
	/** Файл из фона: тот же, но без cookie; сбой — `ok: false`. */
	fetchBg: (url: string) => Promise<FetchText>;
	/** Длина видео в мс; 0 — неизвестна. */
	durationMs: () => number;
	/** Хост, адрес и заголовок верхней страницы. */
	meta: () => { site: string; pageUrl: string; title: string };
	now?: () => number;
	/** Сколько ждём английскую дорожку после старта и после смены видео, мс. */
	settleMs?: number;
	/** Тишина после загрузки дорожки, прежде чем выбирать, мс. */
	debounceMs?: number;
	/** Файлы, пойманные не раньше чем за столько до смены видео, считаются файлами нового, мс. */
	staleMs?: number;
}

export interface WebSource extends SubtitleSource {
	/** Ключ открытого видео: пока дорожки нет — `null`. По нему держится временное включение (E). */
	videoId: ReadonlySignal<string | null>;
	/** Главное видео сменилось: сбросить дорожку и искать заново. */
	videoChanged(): void;
	/** Реплики всех загруженных дорожек этого видео (любой язык): по ним ищутся субтитры плеера. */
	loadedCues(): readonly (readonly Cue[])[];
}

type Emit = { track: Track | null; videoId: string; missing?: MissingTrack };

function parseFile(text: string): ParsedSubtitles {
	const parsed = parseSubtitleFile(text);
	if (!parsed?.cues.length) throw new Error("не субтитры");
	return parsed;
}

export function createWebSource(deps: WebSourceDeps): WebSource {
	const { store } = deps;
	const now = deps.now ?? Date.now;
	const settleMs = deps.settleMs ?? 8000;
	const debounceMs = deps.debounceMs ?? 500;
	const staleMs = deps.staleMs ?? 10_000;

	const trackCbs: ((
		track: Track | null,
		videoId: string,
		missing?: MissingTrack,
	) => void)[] = [];
	const resetCbs: (() => void)[] = [];
	const videoId = signal<string | null>(null);

	const loaded: LoadedTrack[] = [];
	const tried = new Set<string>();
	let attempts = 0;
	let inFlight = 0;
	let active = false;
	// Прошло ли время ожидания английской дорожки: до него дорожки прежнего видео не берём.
	let settled = false;
	// Поколение видео: ответ, пришедший после смены видео, отбрасывается.
	let gen = 0;
	let decideSeq = 0;
	// Id выбранной дорожки и то, что ядру отдано последним (его повторяет `setActive(true)`).
	let deliveredId: string | null = null;
	let lastEmit: Emit | null = null;
	let saidNone = false;
	let settleTimer: ReturnType<typeof setTimeout> | undefined;
	let decideTimer: ReturnType<typeof setTimeout> | undefined;

	const emit = (next: Emit) => {
		lastEmit = next;
		if (!active) return;
		for (const cb of trackCbs) cb(next.track, next.videoId, next.missing);
	};

	const scheduleDecide = () => {
		clearTimeout(decideTimer);
		decideTimer = setTimeout(() => void decide(), debounceMs);
	};

	const startSettle = () => {
		settled = false;
		clearTimeout(settleTimer);
		settleTimer = setTimeout(() => {
			settled = true;
			scheduleDecide();
		}, settleMs);
	};

	/** Файл или, если не вышло, реплики из `textTracks`; ничего не вышло — `null`. */
	async function fetchParsed(caught: Caught): Promise<ParsedSubtitles | null> {
		if (caught.url) {
			try {
				// Кто успел первым: у Alloha фон получает 403, кадр — 200; у хостов без CORS наоборот.
				return await Promise.any([
					deps.fetchFrame(caught.url).then(parseFile),
					deps.fetchBg(caught.url).then((res) => {
						if (!res.ok)
							throw new Error(`фон: ${res.status} ${res.error ?? ""}`);
						return parseFile(res.text);
					}),
				]);
			} catch {
				// оба пути не вышли — пробуем прочитать дорожку у плеера
			}
		}
		if (!caught.read) return null;
		try {
			const cues: Cue[] = await caught.read();
			return cues.length
				? { format: "vtt", cues, lang: null, textType: null }
				: null;
		} catch {
			return null;
		}
	}

	async function load(caught: Caught) {
		if (tried.has(caught.id) || attempts >= MAX_FILES) return;
		tried.add(caught.id);
		attempts++;
		const myGen = gen;
		inFlight++;
		try {
			const parsed = await fetchParsed(caught);
			if (!parsed) {
				if (import.meta.env.DEV)
					console.info(`[Words EX] дорожка не загрузилась: ${caught.id}`);
				return;
			}
			loaded.push({
				id: caught.id,
				url: caught.url,
				label: caught.label,
				srclang: caught.srclang,
				parsed,
				seenAt: caught.seenAt,
				// Загрузка шла через смену видео: файл новый, если плеер взял его недавно.
				stale: myGen !== gen && caught.seenAt < now() - staleMs,
			});
		} finally {
			inFlight--;
			scheduleDecide();
		}
	}

	const loadAll = () => {
		for (const caught of deps.list()) void load(caught);
	};

	async function decide() {
		const seq = ++decideSeq;
		const myGen = gen;
		const choice = chooseWebTrack(loaded, deps.durationMs(), settled);
		if (!choice) {
			// Английской нет и ждать нечего: один раз говорим «субтитров нет».
			if (settled && inFlight === 0 && !saidNone && deliveredId === null) {
				saidNone = true;
				emit({ track: null, videoId: deps.meta().site, missing: "none" });
			}
			return;
		}
		const { pick, kind } = choice;
		if (deliveredId === pick.id) return;

		const hash = contentKey(pick.parsed.cues);
		// Выключено: только ключ видео — по нему E включает это видео. Запись и показ — при включении.
		if (!active) {
			videoId.value = hash;
			return;
		}
		const vKey = videoKey("web", hash);
		const trackId = trackIdOf("en", kind);
		const tKey = trackKey(vKey, trackId);
		const page = deps.meta();
		const parsedMeta = webMeta(page.title, page.pageUrl, page.site);
		const meta: VideoMeta = {
			platform: "web",
			videoId: hash,
			title: parsedMeta.title,
			...(parsedMeta.show && { show: parsedMeta.show }),
			...(parsedMeta.season !== undefined && { season: parsedMeta.season }),
			...(parsedMeta.episode !== undefined && { episode: parsedMeta.episode }),
			site: page.site,
			pageUrl: page.pageUrl,
			durationMs: deps.durationMs(),
		};
		await store
			.openVideo(meta)
			.catch((error: unknown) =>
				console.warn("[Words EX] видео не записалось", error),
			);

		// Дорожка в кэше лежит после чистки OCR; нашлась — чистить и писать заново не нужно.
		let cues: Cue[] | undefined;
		try {
			const record = await store.getTrack(tKey);
			if (record?.cues.length) {
				cues = record.cues;
				if (import.meta.env.DEV)
					console.info(`[Words EX] субтитры из кэша: ${tKey}`);
			}
		} catch (error) {
			console.warn("[Words EX] кэш субтитров недоступен", error);
		}
		if (!cues) {
			const fixed = await store
				.fixOcr(pick.parsed.cues)
				.catch(() => pick.parsed.cues);
			cues = fixed;
			store
				.putTrack({
					key: tKey,
					videoKey: vKey,
					trackId,
					lang: "en",
					kind,
					cues: fixed,
					fetchedAt: now(),
				})
				.catch((error: unknown) =>
					console.warn("[Words EX] дорожка не сохранилась", error),
				);
		}
		if (seq !== decideSeq || myGen !== gen) return;

		// Пришла лучшая дорожка, а прежняя уже отдана: ядро сначала сбрасывает состояние.
		if (deliveredId !== null) for (const cb of resetCbs) cb();
		deliveredId = pick.id;
		saidNone = false;
		videoId.value = hash;
		emit({ track: { videoKey: vKey, trackKey: tKey, cues }, videoId: hash });
	}

	startSettle();
	deps.onChange(loadAll);
	loadAll();

	return {
		videoId,
		onTrack: (cb) => void trackCbs.push(cb),
		onReset: (cb) => void resetCbs.push(cb),
		loadedCues: () =>
			loaded.filter((track) => !track.stale).map((track) => track.parsed.cues),
		setActive(on) {
			active = on;
			if (!on) return;
			// Включённый источник сразу присылает дорожку, если она уже есть; выбранную, пока был
			// выключен, — дописывает в БД и отдаёт.
			if (lastEmit)
				for (const cb of trackCbs)
					cb(lastEmit.track, lastEmit.videoId, lastEmit.missing);
			else void decide();
		},
		videoChanged() {
			gen++;
			decideSeq++;
			for (const track of loaded) track.stale = track.seenAt < now() - staleMs;
			deliveredId = null;
			lastEmit = null;
			saidNone = false;
			attempts = 0;
			videoId.value = null;
			for (const cb of resetCbs) cb();
			startSettle();
			loadAll();
			scheduleDecide();
		},
	};
}
