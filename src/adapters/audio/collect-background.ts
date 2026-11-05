import { browser } from "#imports";
import type { EpisodeStatus } from "../../core/episode-status";
import { audioPlanOf, saveClip } from "../../db/library";
import { enqueuePack } from "../../db/outbox";
import type { WordsDb } from "../../db/schema";
import { peeksChanged, wordsChanged } from "../../db/serve";
import { tabStatusKey } from "../tab-status";
import {
	AUDIO_CHANNEL,
	COLLECT_COMMAND,
	type CollectRequest,
	type CollectState,
	type CutResult,
	endShiftFor,
	HEARD_PEAK,
	RING_WARMUP_MS,
	type RingOpenResult,
	readAudioSource,
	readCollectState,
	START_SHIFT_MS,
	writeCollectState,
} from "./collect";
import { fromBase64 } from "./pcm";

// «Собрать аудио», фон (F8): кольцо в offscreen, сбор ведёт страница, клипы ложатся в БД.
// Состояние — только в `storage.session`: фон засыпает.

const STALE_MS = 10 * 60_000;

let creating: Promise<void> | null = null;

async function ensureOffscreen() {
	const contexts = await browser.runtime.getContexts({
		contextTypes: ["OFFSCREEN_DOCUMENT"],
	});
	if (contexts.length) return;
	creating ??= browser.offscreen
		.createDocument({
			url: "offscreen.html",
			reasons: ["USER_MEDIA"],
			justification: "Запись звука вкладки для карточек Words",
		})
		.finally(() => {
			creating = null;
		});
	await creating;
}

// Запись состояния — по одной: гонка двух потеряла бы одну.
let writing: Promise<void> = Promise.resolve();
function chain(job: () => Promise<void>) {
	writing = writing.then(job, job);
	return writing;
}

const update = (patch: (state: CollectState) => void) =>
	chain(async () => {
		const state = await readCollectState();
		if (!state) return;
		patch(state);
		await writeCollectState(state);
	});

const send = <T>(req: CollectRequest) =>
	browser.runtime.sendMessage(req) as Promise<T>;

async function videoKeyOf(tabId: number): Promise<string | null> {
	const key = tabStatusKey(tabId);
	const status = (await browser.storage.session.get(key))[key] as
		| EpisodeStatus
		| undefined;
	return status?.subtitles.kind === "track" ? status.subtitles.videoKey : null;
}

type Answer = { ok: boolean; error?: string; done?: number; failed?: number };

async function ringClose() {
	await send({ channel: AUDIO_CHANNEL, op: "ring-close" }).catch(
		() => undefined,
	);
}

async function onCollect(req: {
	tabId: number;
	streamId?: string;
}): Promise<Answer> {
	const { tabId } = req;
	const old = await readCollectState();
	// Кольцо одно на расширение, поэтому чужой сбор тоже мешает. Зависший (фон упал) через
	// 10 минут не считается.
	if (
		old &&
		old.finishedAt === undefined &&
		Date.now() - old.startedAt < STALE_MS
	)
		return { ok: false, error: "сбор уже идёт" };
	const videoKey = await videoKeyOf(tabId);
	if (!videoKey)
		return { ok: false, error: "на вкладке нет видео с субтитрами" };
	const lines = await audioPlanOf(openDbRef(), videoKey);
	if (!lines.length) {
		// Звук записывать нечего, но недоставленные голоса слов догоняем (М4b).
		if (await enqueuePack(openDbRef(), videoKey, lines).catch(() => false))
			afterCollectRef?.();
		return { ok: true, done: 0, failed: 0 };
	}
	const startedAt = Date.now();
	const refuse = async (error: string): Promise<Answer> => {
		await chain(() =>
			writeCollectState({
				tabId,
				videoKey,
				total: lines.length,
				done: 0,
				failed: 0,
				startedAt,
				finishedAt: Date.now(),
				error,
			}),
		);
		return { ok: false, error };
	};

	const source = await readAudioSource();
	let streamId = req.streamId;
	if (source === "tab" && !streamId) {
		try {
			streamId = await browser.tabCapture.getMediaStreamId({
				targetTabId: tabId,
			});
		} catch (error) {
			return refuse(String(error));
		}
	}
	try {
		await ensureOffscreen();
		const opened = await send<RingOpenResult | undefined>({
			channel: AUDIO_CHANNEL,
			op: "ring-open",
			source,
			...(streamId && { streamId }),
		});
		if (!opened?.ok) return refuse(opened?.error ?? "offscreen не ответил");
	} catch (error) {
		return refuse(String(error));
	}

	await chain(() =>
		writeCollectState({
			tabId,
			videoKey,
			total: lines.length,
			done: 0,
			failed: 0,
			startedAt,
		}),
	);
	let result: { done: number; failed: number } | undefined;
	try {
		await new Promise((resolve) => setTimeout(resolve, RING_WARMUP_MS));
		result = (await browser.tabs.sendMessage(tabId, {
			channel: AUDIO_CHANNEL,
			op: "collect-run",
			videoKey,
			lines,
		} satisfies CollectRequest)) as
			| { done: number; failed: number }
			| undefined;
		return { ok: true, ...result };
	} catch (error) {
		await update((state) => {
			state.error = String(error);
		});
		return { ok: false, error: String(error) };
	} finally {
		await update((state) => {
			if (result) {
				state.done = result.done;
				state.failed = result.failed;
			}
			state.finishedAt = Date.now();
		});
		// Клипы, что успели лечь, уходят в Words (М4b), даже если сбор остановлен. Раньше
		// `ringClose`: закрытие записи может зависнуть, а клипам оно не нужно.
		try {
			const queued = await enqueuePack(openDbRef(), videoKey, lines);
			console.info(
				`[Words EX] пакет сбора ${queued ? "в очереди" : "не нужен"}`,
			);
			if (queued) afterCollectRef?.();
		} catch (error) {
			console.warn("[Words EX] пакет сбора не встал в очередь", error);
		}
		await ringClose();
	}
}

async function onClip(
	req: Extract<CollectRequest, { op: "clip" }>,
	tabId: number | undefined,
): Promise<{ ok: boolean; error?: string }> {
	const state = await readCollectState();
	if (!state || state.tabId !== tabId || state.finishedAt !== undefined)
		return { ok: false, error: "сбор не идёт" };
	if ("error" in req) return { ok: false, error: req.error };
	const tab =
		tabId === undefined
			? undefined
			: await browser.tabs.get(tabId).catch(() => undefined);
	const cut = await send<CutResult | undefined>({
		channel: AUDIO_CHANNEL,
		op: "ring-cut",
		fromEpoch: req.fromEpoch,
		toEpoch: req.toEpoch,
		fromShiftMs: START_SHIFT_MS,
		toShiftMs: endShiftFor(tab?.url),
	});
	if (!cut?.ok || !cut.clip)
		return { ok: false, error: cut?.error ?? "offscreen не ответил" };
	if ((cut.peak ?? 0) < HEARD_PEAK)
		return { ok: false, error: "тишина: звук вкладки не записался" };
	await saveClip(
		openDbRef(),
		{
			id: crypto.randomUUID(),
			bytes: fromBase64(cut.clip),
			ext: cut.codec ?? "m4a",
			...(cut.seconds !== undefined && { seconds: cut.seconds }),
			createdAt: Date.now(),
		},
		req.line.wordIds,
		req.line.peekKeys,
	);
	await Promise.all([wordsChanged(), peeksChanged()]);
	return { ok: true };
}

let dbRef: WordsDb | null = null;
let afterCollectRef: (() => void) | undefined;
const openDbRef = (): WordsDb => {
	if (!dbRef) throw new Error("БД не открыта");
	return dbRef;
};

export function serveAudioCollect(db: WordsDb, afterCollect?: () => void) {
	dbRef = db;
	afterCollectRef = afterCollect;
	browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
		const req = msg as CollectRequest | undefined;
		if (req?.channel !== AUDIO_CHANNEL) return;
		let job: Promise<unknown>;
		if (req.op === "collect") job = onCollect(req);
		else if (req.op === "clip") job = onClip(req, sender.tab?.id);
		else if (req.op === "collect-stop")
			job = (async () => {
				const tabId = req.tabId ?? (await readCollectState())?.tabId;
				if (tabId !== undefined)
					await browser.tabs
						.sendMessage(tabId, {
							channel: AUDIO_CHANNEL,
							op: "collect-stop",
						} satisfies CollectRequest)
						.catch(() => undefined);
				return { ok: true };
			})();
		else if (req.op === "progress") {
			void update((state) => {
				state.done = req.done;
				state.failed = req.failed;
				state.total = req.total;
				if (req.error) state.error = req.error;
			});
			return;
		} else if (req.op === "ring-ended") {
			console.info("[Words EX] захват звука закончился", req.error ?? "");
			return;
		} else return;
		job.then(sendResponse, (error: unknown) =>
			sendResponse({ ok: false, error: String(error) }),
		);
		return true;
	});
	browser.tabs.onRemoved.addListener((tabId) => {
		void readCollectState().then((state) => {
			if (state?.tabId === tabId && state.finishedAt === undefined)
				void ringClose();
		});
	});
	// Горячая клавиша — право на захват (`activeTab`) и сразу запуск сбора.
	browser.commands.onCommand.addListener((command, tab) => {
		if (command === COLLECT_COMMAND && tab?.id !== undefined)
			void onCollect({ tabId: tab.id });
	});
}
