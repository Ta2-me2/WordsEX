import { browser } from "#imports";
import {
	appendClip,
	PROTO_CHANNEL,
	PROTO_CLIPS_KEY,
	type ProtoClip,
	type ProtoRequest,
	type RingOpenResult,
	readProtoClips,
	readProtoOptions,
	readProtoState,
	writeProtoState,
} from "./proto";
import type { RecordResult } from "./spike";
import { ensureOffscreen } from "./spike-background";

// Прототипы записи (этап 22), фон: кольцо в offscreen и журнал клипов. Состояние — только
// в `storage.session`: фон засыпает.

// Запись журнала и состояния — по одной: гонка двух потеряла бы одну.
let writing: Promise<void> = Promise.resolve();
function chain(job: () => Promise<void>) {
	writing = writing.then(job, job);
	return writing;
}

const addClip = (clip: ProtoClip) =>
	chain(async () => {
		const clips = appendClip(await readProtoClips(), clip);
		await browser.storage.session.set({ [PROTO_CLIPS_KEY]: clips });
	});

const setRing = (ring: Awaited<ReturnType<typeof readProtoState>>["ring"]) =>
	chain(async () => writeProtoState({ ...(await readProtoState()), ring }));

const send = <T>(req: ProtoRequest) =>
	browser.runtime.sendMessage(req) as Promise<T>;

async function ringStart(
	tabId: number,
	streamId?: string,
): Promise<RingOpenResult> {
	await ensureOffscreen();
	const { source } = await readProtoOptions();
	const result = await send<RingOpenResult | undefined>({
		channel: PROTO_CHANNEL,
		op: "ring-open",
		source,
		...(streamId && { streamId }),
	});
	if (!result) return { ok: false, error: "offscreen не ответил" };
	if (result.ok)
		await setRing({
			tabId,
			source,
			startedAt: Date.now(),
		});
	return result;
}

async function ringStop() {
	await send({ channel: PROTO_CHANNEL, op: "ring-close" }).catch(
		() => undefined,
	);
	await setRing(null);
}

async function onClip(
	req: Extract<ProtoRequest, { op: "clip" }>,
	tabId: number | undefined,
): Promise<{ ok: boolean; error?: string }> {
	const state = await readProtoState();
	if (!state.ring || state.ring.tabId !== tabId)
		return { ok: false, error: "буфер выключен" };
	const base = { ...req.phrase, at: Date.now() };
	if ("error" in req) {
		await addClip({ ...base, ok: false, error: req.error });
		return { ok: false, error: req.error };
	}
	const { shiftMs } = await readProtoOptions();
	const result = await send<RecordResult | undefined>({
		channel: PROTO_CHANNEL,
		op: "ring-cut",
		fromEpoch: req.fromEpoch,
		toEpoch: req.toEpoch,
		shiftMs,
	});
	const cut = result ?? { ok: false, error: "offscreen не ответил" };
	await addClip({
		...base,
		fromMs: req.fromMs,
		toMs: req.toMs,
		full: req.full,
		waitedMs: req.waitedMs,
		...cut,
	});
	return { ok: cut.ok, ...(cut.error && { error: cut.error }) };
}

const setCollect = (
	update: (
		collect: NonNullable<Awaited<ReturnType<typeof readProtoState>>["collect"]>,
	) => void,
	init?: Awaited<ReturnType<typeof readProtoState>>["collect"],
) =>
	chain(async () => {
		const state = await readProtoState();
		const collect = init ?? state.collect;
		if (!collect) return;
		update(collect);
		await writeProtoState({ ...state, collect });
	});

async function onCollect(
	req: Extract<ProtoRequest, { op: "collect" }>,
): Promise<{ ok: boolean; error?: string; done?: number; failed?: number }> {
	const opened = await ringStart(req.tabId, req.streamId);
	if (!opened.ok)
		return { ok: false, error: opened.error ?? "кольцо не открылось" };
	await setCollect(() => undefined, {
		tabId: req.tabId,
		done: 0,
		failed: 0,
		total: req.steps.length,
		startedAt: Date.now(),
	});
	let result: { done: number; failed: number } | undefined;
	try {
		result = (await browser.tabs.sendMessage(req.tabId, {
			channel: PROTO_CHANNEL,
			op: "collect-run",
			steps: req.steps,
		} satisfies ProtoRequest)) as { done: number; failed: number } | undefined;
		return { ok: true, ...result };
	} catch (error) {
		return { ok: false, error: String(error) };
	} finally {
		await setCollect((collect) => {
			if (result) {
				collect.done = result.done;
				collect.failed = result.failed;
			}
			collect.finishedAt = Date.now();
		});
		await ringStop();
	}
}

export function serveAudioProto() {
	browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
		const req = msg as ProtoRequest | undefined;
		if (req?.channel !== PROTO_CHANNEL) return;
		let job: Promise<unknown>;
		if (req.op === "clip") job = onClip(req, sender.tab?.id);
		else if (req.op === "collect") job = onCollect(req);
		else if (req.op === "collect-stop")
			job = (async () => {
				const tabId = req.tabId ?? (await readProtoState()).collect?.tabId;
				if (tabId !== undefined)
					await browser.tabs
						.sendMessage(tabId, {
							channel: PROTO_CHANNEL,
							op: "collect-stop",
						} satisfies ProtoRequest)
						.catch(() => undefined);
				return { ok: true };
			})();
		else if (req.op === "progress") {
			void setCollect((collect) => {
				collect.done = req.done;
				collect.failed = req.failed;
				collect.total = req.total;
			});
			return;
		} else if (req.op === "ring-ended") {
			void setRing(null);
			return;
		} else return;
		job.then(sendResponse, (error: unknown) =>
			sendResponse({ ok: false, error: String(error) }),
		);
		return true;
	});
	browser.tabs.onRemoved.addListener((tabId) => {
		void readProtoState().then((state) => {
			if (state.ring?.tabId === tabId) void ringStop();
		});
	});
}
