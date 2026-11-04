import { browser } from "#imports";
import type { PlayerControl } from "../../core/ports";
import { type CollectStep, PROTO_CHANNEL, type ProtoRequest } from "./proto";
import { CLIP_PAD_MS, createTimeline, LIVE_GAP_MS, locate } from "./timeline";

// Прототипы записи (этап 22), контент-скрипт: таймлайн кадров и запросы клипов.

const epoch = () => performance.timeOrigin + performance.now();

const POLL_MS = 50;
// Запас на дорогу до места: Netflix доводит перемотку секундами.
const ARRIVE_SLACK_MS = 10_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const send = (req: ProtoRequest) =>
	browser.runtime.sendMessage(req) as Promise<
		{ ok: boolean; error?: string } | undefined
	>;

/**
 * «Собрать аудио» (F8): кадры видео копятся в таймлайне; по команде фона страница сама
 * перематывает к фразам и играет их на 1×, клип режется по таймлайну.
 */
export function attachAudioProto(deps: {
	player: PlayerControl;
	/** Текущий `<video>`: у Netflix он меняется со сменой серии. Скорость читаем с него. */
	video: () => HTMLVideoElement;
	/** Отменить подсмотр перед своим управлением плеером (сбор аудио). */
	release: () => void;
}): void {
	const timeline = createTimeline();

	deps.player.onFrame((ms) =>
		timeline.frame(
			ms,
			epoch(),
			!deps.player.paused() && deps.video().playbackRate === 1,
		),
	);

	let stopped = false;

	/** Кусок после нашей перемотки дошёл до конца шага и всё ещё идёт. */
	const arrived = (step: CollectStep, startedAt: number) => {
		const seg = timeline.segments().at(-1);
		const first = seg?.points[0]?.media;
		const last = seg?.points.at(-1);
		return (
			!!seg &&
			first !== undefined &&
			!!last &&
			last.epoch >= startedAt &&
			epoch() - last.epoch <= LIVE_GAP_MS &&
			first <= step.startMs - CLIP_PAD_MS &&
			last.media >= step.untilMs
		);
	};

	const collect = async (steps: CollectStep[]) => {
		deps.release();
		stopped = false;
		const origin = deps.player.currentMs();
		let done = 0;
		let failed = 0;
		const phraseOf = ({
			videoKey,
			cueId,
			text,
			startMs,
			endMs,
		}: CollectStep) => ({
			videoKey,
			cueId,
			text,
			startMs,
			endMs,
		});
		const fail = async (step: CollectStep, error: string, waitedMs = 0) => {
			failed++;
			await send({
				channel: PROTO_CHANNEL,
				op: "clip",
				phrase: phraseOf(step),
				waitedMs,
				error,
			});
		};
		const progress = () =>
			void send({
				channel: PROTO_CHANNEL,
				op: "progress",
				done,
				failed,
				total: steps.length,
			});
		for (const [i, step] of steps.entries()) {
			if (stopped) break;
			if (deps.video().playbackRate !== 1) {
				for (const rest of steps.slice(i)) await fail(rest, "скорость не 1×");
				break;
			}
			const startedAt = epoch();
			deps.player.seek(step.seekMs);
			deps.player.play();
			const limit = startedAt + (step.untilMs - step.seekMs) + ARRIVE_SLACK_MS;
			while (!stopped && !arrived(step, startedAt) && epoch() < limit)
				await sleep(POLL_MS);
			deps.player.pause();
			if (stopped) break;
			const waitedMs = epoch() - startedAt;
			if (!arrived(step, startedAt)) {
				await fail(step, "не доиграла до конца фразы", waitedMs);
				progress();
				continue;
			}
			const found = locate(
				timeline.segments(),
				{ startMs: step.startMs, endMs: step.endMs },
				epoch(),
			);
			if (found.kind === "fail") {
				await fail(step, found.reason, waitedMs);
			} else {
				const answer = await send({
					channel: PROTO_CHANNEL,
					op: "clip",
					phrase: phraseOf(step),
					waitedMs,
					fromMs: found.fromMs,
					toMs: found.toMs,
					fromEpoch: found.fromEpoch,
					toEpoch: found.toEpoch,
					full: found.full,
				});
				if (answer?.ok) done++;
				else failed++;
			}
			progress();
		}
		deps.player.pause();
		deps.player.seek(origin);
		return { done, failed };
	};

	browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
		const req = msg as ProtoRequest | undefined;
		if (req?.channel !== PROTO_CHANNEL) return;
		if (req.op === "collect-stop") {
			stopped = true;
			return;
		}
		if (req.op !== "collect-run") return;
		void collect(req.steps).then(sendResponse);
		return true;
	});
}
