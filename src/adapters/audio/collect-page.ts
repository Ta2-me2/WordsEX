import { browser } from "#imports";
import { timeCode } from "../../core/collection";
import type { Cue } from "../../core/cues";
import type { PlayerControl } from "../../core/ports";
import {
	AUDIO_CHANNEL,
	type CollectRequest,
	type CollectStep,
	toSteps,
} from "./collect";
import { createTimeline, EDGE_MS, LIVE_GAP_MS, locate } from "./timeline";

// «Собрать аудио», контент-скрипт (F8): таймлайн кадров, перемотка к фразам и запросы клипов.

const epoch = () => performance.timeOrigin + performance.now();

const POLL_MS = 50;
// Запас на дорогу до места: Netflix доводит перемотку секундами.
const ARRIVE_SLACK_MS = 10_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const send = (req: CollectRequest) =>
	browser.runtime.sendMessage(req) as Promise<
		{ ok: boolean; error?: string } | undefined
	>;

/**
 * По команде фона страница сама перематывает к фразам и играет их на 1×; кадры видео копятся в
 * таймлайне, клип режется по нему. Перемотка и воспроизведение — только через `PlayerControl`.
 */
export function attachAudioCollect(deps: {
	player: PlayerControl;
	/** Текущий `<video>`: у Netflix он меняется со сменой серии. Скорость читаем с него. */
	video: () => HTMLVideoElement;
	/** Отменить подсмотр перед своим управлением плеером. */
	release: () => void;
	/** Серия вкладки и её фразы после очистки и перенарезки. */
	context: () => { videoKey?: string; cues: readonly Cue[] };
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
			// Фраза с начала видео: первый кадр после перемотки бывает чуть позже 0 (как в `locate`).
			first <= step.fromMs + EDGE_MS &&
			last.media >= step.untilMs
		);
	};

	const collect = async ({
		videoKey,
		lines,
	}: Extract<CollectRequest, { op: "collect-run" }>) => {
		const total = lines.length;
		const progress = (done: number, failed: number, error?: string) =>
			void send({
				channel: AUDIO_CHANNEL,
				op: "progress",
				done,
				failed,
				total,
				...(error && { error }),
			});
		if (deps.context().videoKey !== videoKey) {
			progress(0, total, "серия сменилась");
			return { done: 0, failed: total };
		}
		deps.release();
		stopped = false;
		const steps = toSteps(lines, deps.context().cues);
		const origin = deps.player.currentMs();
		let done = 0;
		let failed = 0;
		let lastError: string | undefined;
		// Причина с временем фразы: панель показывает, какая именно не записалась.
		const fail = (error: string, step?: CollectStep) => {
			failed++;
			lastError = step ? `${timeCode(step.startMs)} ${error}` : error;
		};
		const where = (step: CollectStep) => {
			const seg = timeline.segments().at(-1);
			return `видео на ${Math.round(deps.player.currentMs())} мс, нужно ${step.untilMs}, кусок ${seg?.points[0]?.media ?? "—"}–${seg?.points.at(-1)?.media ?? "—"}, клип ${step.fromMs}–${step.toMs}`;
		};
		for (const [i, step] of steps.entries()) {
			if (stopped) break;
			if (deps.context().videoKey !== videoKey) {
				for (let n = i; n < steps.length; n++) fail("серия сменилась");
				break;
			}
			if (deps.video().playbackRate !== 1) {
				for (let n = i; n < steps.length; n++) fail("скорость не 1×");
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
			if (!arrived(step, startedAt)) {
				fail(`не доиграла до конца фразы (${where(step)})`, step);
				progress(done, failed, lastError);
				continue;
			}
			const found = locate(
				timeline.segments(),
				{
					startMs: step.startMs,
					endMs: step.endMs,
					fromMs: step.fromMs,
					toMs: step.toMs,
				},
				epoch(),
			);
			const line = {
				cueId: step.cueId,
				startMs: step.startMs,
				endMs: step.endMs,
				text: step.text,
				wordIds: step.wordIds,
				peekKeys: step.peekKeys,
			};
			if (found.kind === "fail") {
				fail(found.reason, step);
			} else {
				const answer = await send({
					channel: AUDIO_CHANNEL,
					op: "clip",
					line,
					fromEpoch: found.fromEpoch,
					toEpoch: found.toEpoch,
				});
				if (answer?.ok) done++;
				else fail(answer?.error ?? "фон не ответил", step);
			}
			progress(done, failed, lastError);
		}
		deps.player.pause();
		deps.player.seek(origin);
		return { done, failed };
	};

	browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
		const req = msg as CollectRequest | undefined;
		if (req?.channel !== AUDIO_CHANNEL) return;
		if (req.op === "collect-stop") {
			stopped = true;
			return;
		}
		if (req.op !== "collect-run") return;
		void collect(req).then(sendResponse);
		return true;
	});
}
