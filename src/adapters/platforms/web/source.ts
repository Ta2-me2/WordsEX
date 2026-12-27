import { type ReadonlySignal, signal } from "@preact/signals";
import { contentKey } from "../../../core/content-key";
import type { Cue } from "../../../core/cues";
import {
	type ParsedSubtitles,
	parseSubtitleFile,
} from "../../../core/formats/parse";
import type { LangCode } from "../../../core/languages";
import { clampOffset } from "../../../core/offset";
import type {
	CueFixer,
	MissingTrack,
	SubtitleSource,
	Track,
	VideoOffsetStore,
	VideoStore,
} from "../../../core/ports";
import { langFromText } from "../../../core/text-lang";
import {
	type TrackKind,
	trackIdOf,
	trackKey,
	type VideoMeta,
	videoKey,
} from "../../../core/video";
import type { Caught } from "./catcher";
import type { FetchText, WebPanelState } from "./messages";
import { webMeta } from "./meta";
import { type Pin, type PinStore, pickOf, pinKey } from "./pins";
import { chooseWebTrack, type LoadedTrack, trackRows } from "./tracks";

// Источник субтитров «любого сайта» (этап Л3, SPEC F15, DECISIONS п. 204–206, 210–211, 215):
// качает пойманные дорожки, выбирает дорожку изучаемого языка (Я2b-2) и отдаёт ядру. Ключ видео — по тексту реплик, а не
// по адресу. Выключенный качает и выбирает дорожку, чтобы знать ключ видео (на нём держится
// временное включение клавишей E), но ядру её не отдаёт и в БД ничего не пишет (DECISIONS п. 224).
// Л5: дорожку можно выбрать в панели или дать свой файл (`<lang>.file`); выбор, файл и сдвиг помнит
// привязка страницы (`pins.ts`). Порядок: файл → выбранная дорожка → автовыбор.

const MAX_FILES = 20;

export interface WebSourceDeps {
	/** `setVideoOffset` — копия сдвига в записи видео для экспорта и Words (Л6). */
	store: VideoStore & CueFixer & VideoOffsetStore;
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
	/** Привязки страниц: выбор дорожки, свой файл и сдвиг (Л5). */
	pins: PinStore;
	/** Изучаемые языки (F17); пока не прочитаны — `null`, дорожку сами не выбираем. */
	learning: () => readonly LangCode[] | null;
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
	/** Изучаемые языки прочитаны или сменились: выбрать дорожку заново. */
	languagesChanged(): void;
	/** Реплики всех загруженных дорожек этого видео (любой язык): по ним ищутся субтитры плеера. */
	loadedCues(): readonly (readonly Cue[])[];
	/** Дорожки и выбор для панели «Серия» (Л5). */
	panel: ReadonlySignal<WebPanelState | null>;
	/** Сдвиг субтитров, мс: `> 0` — субтитры позже видео (Л5). */
	offset: ReadonlySignal<number>;
	/** Выбрать дорожку по хешу; `null` — автовыбор. Файл и сдвиг сбрасываются. */
	pick(hash: string | null): Promise<void>;
	/** Свой файл субтитров: дорожка `<язык файла>.file` этого видео. */
	useFile(
		name: string,
		text: string,
	): Promise<
		| { ok: true; cues: number }
		| { ok: false; error: "not-subtitles" | "no-video" }
	>;
	/** Убрать свой файл: снова выбранная дорожка или автовыбор. */
	clearFile(): Promise<void>;
	setOffset(ms: number): Promise<void>;
}

/** Что отдаём ядру: пойманная дорожка или свой файл. */
interface Target {
	id: string;
	hash: string;
	trackId: string;
	kind: TrackKind;
	lang: string;
	/** Реплики до чистки OCR (у файла из кэша — уже чищенные). */
	raw: Cue[];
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
	// Хеш показанной дорожки: панель отмечает его в списке.
	let deliveredHash: string | null = null;
	// Привязка страницы, прочитанная последней.
	let pin: Pin | null = null;
	const offset = signal(0);
	// Сколько сдвигов из панели ещё пишется в привязку.
	let savingOffset = 0;
	const panel = signal<WebPanelState | null>(null);
	let settleTimer: ReturnType<typeof setTimeout> | undefined;
	let decideTimer: ReturnType<typeof setTimeout> | undefined;

	const emit = (next: Emit) => {
		lastEmit = next;
		if (!active) return;
		for (const cb of trackCbs) cb(next.track, next.videoId, next.missing);
	};

	const currentKey = () => {
		const page = deps.meta();
		return pinKey(page.site, page.pageUrl, deps.durationMs());
	};

	const refreshPanel = () => {
		panel.value = {
			tracks: trackRows(loaded, deps.durationMs(), deps.learning() ?? ["en"]),
			mode: pin?.file ? "file" : pin?.pick ? "pick" : "auto",
			current: deliveredHash,
			file: pin?.file ? { name: pin.file.name, cues: pin.file.cues } : null,
			offsetMs: offset.value,
			ready: currentKey() !== null,
		};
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
		if (caught.text !== undefined) {
			try {
				return parseFile(caught.text);
			} catch {
				return null;
			}
		}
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
				hash: contentKey(parsed.cues),
				seenAt: caught.seenAt,
				// Загрузка шла через смену видео: файл новый, если плеер взял его недавно.
				stale: myGen !== gen && caught.seenAt < now() - staleMs,
			});
		} finally {
			inFlight--;
			scheduleDecide();
			refreshPanel();
		}
	}

	const loadAll = () => {
		for (const caught of deps.list()) void load(caught);
	};

	/** Ядру больше нечего показать (убрали файл или выбор): сброс, дальше — «субтитров нет» по правилам. */
	function dropDelivered() {
		for (const cb of resetCbs) cb();
		deliveredId = null;
		deliveredHash = null;
		lastEmit = null;
		saidNone = false;
		videoId.value = null;
	}

	/** Записать видео, взять дорожку из кэша или почистить и сохранить, отдать ядру. */
	async function deliver(target: Target, seq: number, myGen: number) {
		const vKey = videoKey("web", target.hash);
		const tKey = trackKey(vKey, target.trackId);
		const page = deps.meta();
		const parsedMeta = webMeta(page.title, page.pageUrl, page.site);
		const meta: VideoMeta = {
			platform: "web",
			videoId: target.hash,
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
		await store
			.setVideoOffset(vKey, offset.peek())
			.catch((error: unknown) =>
				console.warn("[Words EX] сдвиг видео не записался", error),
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
			const fixed = await store.fixOcr(target.raw).catch(() => target.raw);
			cues = fixed;
			store
				.putTrack({
					key: tKey,
					videoKey: vKey,
					trackId: target.trackId,
					lang: target.lang,
					kind: target.kind,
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
		deliveredId = target.id;
		deliveredHash = target.hash;
		saidNone = false;
		videoId.value = target.hash;
		emit({
			track: { videoKey: vKey, trackKey: tKey, cues },
			videoId: target.hash,
		});
	}

	async function decide() {
		try {
			await decideOnce();
		} finally {
			refreshPanel();
		}
	}

	async function decideOnce() {
		const seq = ++decideSeq;
		const myGen = gen;
		const key = currentKey();
		const read = key ? await deps.pins.get(key).catch(() => null) : null;
		if (seq !== decideSeq || myGen !== gen) return;
		pin = read;
		// Пока клик по сдвигу пишется, прочитанная привязка старее его.
		if (!savingOffset) offset.value = pin?.offsetMs ?? 0;

		// Свой файл: реплики лежат в `tracks`, в привязке — только хеш.
		const file = pin?.file;
		if (file && key) {
			const id = `file:${file.hash}`;
			if (deliveredId === id) return;
			if (!active) {
				videoId.value = file.hash;
				return;
			}
			const fileLang = file.lang ?? "en";
			const fileId = `${fileLang}.file`;
			const record = await store
				.getTrack(trackKey(videoKey("web", file.hash), fileId))
				.catch(() => null);
			if (seq !== decideSeq || myGen !== gen) return;
			if (record?.cues.length) {
				await deliver(
					{
						id,
						hash: file.hash,
						trackId: fileId,
						kind: "file",
						lang: fileLang,
						raw: record.cues,
					},
					seq,
					myGen,
				);
				return;
			}
			// Записи файла в БД больше нет — забываем его, дальше как без файла.
			const rest = pickOf(pin);
			await deps.pins.set(key, rest).catch(() => undefined);
			if (seq !== decideSeq || myGen !== gen) return;
			pin = { ...rest, at: now() };
			offset.value = 0;
		}

		const learning = deps.learning();
		if (!learning) return;
		const wanted = pin?.pick ?? null;
		const choice = chooseWebTrack(
			loaded,
			deps.durationMs(),
			settled,
			learning,
			wanted,
		);
		// Выбранной в панели ещё нет: автовыбор до конца ожидания не показываем.
		if (wanted && choice?.by !== "pick" && !settled) return;
		if (!choice) {
			// Отданного больше нет среди возможных (убрали файл или выбор) — ядру нечего показывать.
			if (deliveredId !== null) dropDelivered();
			// Дорожки изучаемого языка нет и ждать нечего: один раз говорим «субтитров нет».
			if (settled && inFlight === 0 && !saidNone) {
				saidNone = true;
				emit({ track: null, videoId: deps.meta().site, missing: "none" });
			}
			return;
		}
		const { pick, kind, lang } = choice;
		if (deliveredId === pick.id) return;

		// Выключено: только ключ видео — по нему E включает это видео. Запись и показ — при включении.
		if (!active) {
			videoId.value = pick.hash;
			return;
		}
		await deliver(
			{
				id: pick.id,
				hash: pick.hash,
				trackId: trackIdOf(lang, kind),
				kind,
				lang,
				raw: pick.parsed.cues,
			},
			seq,
			myGen,
		);
	}

	/** Новая привязка страницы и решение заново. Длина видео неизвестна — запоминать негде. */
	async function repin(body: (current: Pin | null) => Omit<Pin, "at">) {
		const key = currentKey();
		if (!key) return;
		await deps.pins
			.set(key, body(pin))
			.catch((error: unknown) =>
				console.warn("[Words EX] привязка не сохранилась", error),
			);
		await decide();
	}

	startSettle();
	deps.onChange(loadAll);
	loadAll();
	// Привязка с файлом показывается сразу, не через 8 с ожидания.
	scheduleDecide();

	return {
		videoId,
		onTrack: (cb) => void trackCbs.push(cb),
		onReset: (cb) => void resetCbs.push(cb),
		loadedCues: () =>
			loaded.filter((track) => !track.stale).map((track) => track.parsed.cues),
		panel,
		offset,
		// Выбор дорожки убирает файл и сдвиг: сдвиг был подогнан под другую дорожку.
		pick: (hash) => {
			if (!hash) return repin(() => ({}));
			// Чужой язык — в привязку: по нему фон грузит словарь (этап 32).
			const learning = deps.learning() ?? [];
			const choice = chooseWebTrack(
				loaded,
				deps.durationMs(),
				true,
				learning,
				hash,
			);
			const foreign =
				choice?.by === "pick" && !learning.includes(choice.lang)
					? { pickLang: choice.lang }
					: {};
			return repin(() => ({ pick: hash, ...foreign }));
		},
		async useFile(name, text) {
			const key = currentKey();
			if (!key) return { ok: false, error: "no-video" };
			const parsed = parseSubtitleFile(text);
			if (!parsed?.cues.length) return { ok: false, error: "not-subtitles" };
			const hash = contentKey(parsed.cues);
			const fixed = await store.fixOcr(parsed.cues).catch(() => parsed.cues);
			const vKey = videoKey("web", hash);
			// Язык файла — по тексту; не узнан — первый изучаемый: файл человек дал сам.
			const lang =
				langFromText(parsed.cues) ?? deps.learning()?.[0] ?? ("en" as const);
			await store.putTrack({
				key: trackKey(vKey, `${lang}.file`),
				videoKey: vKey,
				trackId: `${lang}.file`,
				lang,
				kind: "file",
				cues: fixed,
				fetchedAt: now(),
			});
			await repin(() => ({ file: { hash, name, cues: fixed.length, lang } }));
			return { ok: true, cues: fixed.length };
		},
		clearFile: () => repin((current) => pickOf(current)),
		async setOffset(ms) {
			const value = clampOffset(ms);
			offset.value = value;
			const key = currentKey();
			if (key) {
				const body = {
					...pickOf(pin),
					...(pin?.file && { file: pin.file }),
					offsetMs: value,
				};
				pin = { ...body, at: now() };
				savingOffset++;
				await deps.pins
					.set(key, body)
					.catch((error: unknown) =>
						console.warn("[Words EX] сдвиг не сохранился", error),
					);
				savingOffset--;
			}
			if (deliveredHash)
				await store
					.setVideoOffset(videoKey("web", deliveredHash), value)
					.catch((error: unknown) =>
						console.warn("[Words EX] сдвиг видео не записался", error),
					);
			refreshPanel();
		},
		setActive(on) {
			active = on;
			if (!on) return;
			// Включённый источник сразу присылает дорожку, если она уже есть; выбранную, пока был
			// выключен, — дописывает в БД и отдаёт.
			if (lastEmit)
				for (const cb of trackCbs)
					cb(lastEmit.track, lastEmit.videoId, lastEmit.missing);
			// «Субтитров нет» могло устареть: дорожка загрузилась, пока источник был выключен (п. 247).
			if (!lastEmit?.track) void decide();
		},
		languagesChanged() {
			refreshPanel();
			scheduleDecide();
		},
		videoChanged() {
			gen++;
			decideSeq++;
			for (const track of loaded) track.stale = track.seenAt < now() - staleMs;
			deliveredId = null;
			deliveredHash = null;
			lastEmit = null;
			saidNone = false;
			attempts = 0;
			pin = null;
			offset.value = 0;
			videoId.value = null;
			for (const cb of resetCbs) cb();
			startSettle();
			loadAll();
			scheduleDecide();
			refreshPanel();
		},
	};
}
