import { useEffect, useState } from "preact/hooks";
import { browser } from "#imports";
import { fromBase64 } from "../../adapters/audio/pcm";
import {
	type CollectStep,
	collectPlan,
	PROTO_CHANNEL,
	PROTO_CLIPS_KEY,
	type ProtoClip,
	type ProtoOptions,
	type ProtoRequest,
	type ProtoState,
	protoPack,
	readProtoClips,
	readProtoOptions,
	readProtoState,
	writeProtoOptions,
} from "../../adapters/audio/proto";
import { tabStatusKey } from "../../adapters/tab-status";
import { saveFile } from "../../adapters/words/download";
import { createWordspackSink } from "../../adapters/words/wordspack-writer";
import type { EpisodeStatus } from "../../core/episode-status";
import { createDbClient } from "../../db/messages";
import { activeTabId } from "./Episode";

const db = createDbClient();

const sink = createWordspackSink({
	version: browser.runtime.getManifest().version,
});

const send = (req: ProtoRequest) =>
	browser.runtime.sendMessage(req) as Promise<
		{ ok: boolean; error?: string } | undefined
	>;

const time = (at: number) => new Date(at).toLocaleTimeString("ru-RU");
const mmss = (ms: number) => {
	const s = Math.floor(ms / 1000);
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

function play(clip: ProtoClip) {
	const url = URL.createObjectURL(
		new Blob([new Uint8Array(fromBase64(clip.clip ?? ""))], {
			type: clip.codec === "wav" ? "audio/wav" : "audio/mp4",
		}),
	);
	const audio = new Audio(url);
	audio.addEventListener("ended", () => URL.revokeObjectURL(url));
	void audio.play();
}

/** Блок «Прототипы записи» на вкладке «Звук»: этап 22, только в dev и сборке E2E. */
export function AudioProto() {
	const [clips, setClips] = useState<ProtoClip[]>([]);
	const [state, setState] = useState<ProtoState>({ ring: null, collect: null });
	const [opts, setOpts] = useState<ProtoOptions>({ source: "tab", shiftMs: 0 });
	const [note, setNote] = useState("");
	const [error, setError] = useState("");

	// Шаги B: отмеченные фразы дневника видео активной вкладки.
	const [steps, setSteps] = useState<CollectStep[]>([]);
	useEffect(() => {
		const refresh = async () => {
			const tabId = await activeTabId();
			if (tabId === null) return setSteps([]);
			const key = tabStatusKey(tabId);
			const status = (await browser.storage.session.get(key))[key] as
				| EpisodeStatus
				| undefined;
			const videoKey =
				status?.subtitles.kind === "track" ? status.subtitles.videoKey : null;
			setSteps(videoKey ? collectPlan(await db.peeksOf(videoKey)) : []);
		};
		void refresh();
		const timer = setInterval(() => void refresh(), 1500);
		return () => clearInterval(timer);
	}, []);

	useEffect(() => {
		const load = () => {
			void readProtoClips().then(setClips);
			void readProtoState().then(setState);
			void readProtoOptions().then(setOpts);
		};
		load();
		browser.storage.session.onChanged.addListener(load);
		return () => browser.storage.session.onChanged.removeListener(load);
	}, []);

	const change = (patch: Partial<ProtoOptions>) => {
		setOpts({ ...opts, ...patch });
		void writeProtoOptions(patch);
	};

	const collecting = !!state.collect && state.collect.finishedAt === undefined;

	const runB = async () => {
		setError("");
		const tabId = await activeTabId();
		if (tabId === null || !steps.length) return;
		try {
			// Сразу в обработчике клика: право на захват даёт вызов расширения на странице.
			const streamId =
				opts.source === "tab"
					? await browser.tabCapture.getMediaStreamId({ targetTabId: tabId })
					: undefined;
			const answer = await send({
				channel: PROTO_CHANNEL,
				op: "collect",
				tabId,
				...(streamId && { streamId }),
				steps,
			});
			if (!answer?.ok) setError(answer?.error ?? "фон не ответил");
		} catch (e) {
			setError(String(e));
		}
	};

	const save = async (job: () => Promise<string>) => {
		setNote("");
		setError("");
		try {
			setNote(await job());
		} catch (e) {
			setError(`Файл не сохранился: ${e instanceof Error ? e.message : e}`);
		}
	};

	const section = () => {
		const mine = clips;
		return (
			<section data-testid="proto-clips">
				<h3>Клипы</h3>
				<button
					type="button"
					data-testid="proto-pack"
					onClick={() =>
						void save(async () => {
							const file = sink.write(protoPack(mine));
							await saveFile(file);
							return `Скачан файл ${file.name}`;
						})
					}
				>
					Пакет для Words
				</button>
				<ul>
					{mine.map((clip) => (
						<li key={`${clip.at}-${clip.cueId}`} data-testid="proto-clip">
							{time(clip.at)} · {clip.text} · {mmss(clip.startMs)} ·{" "}
							{clip.ok ? "✓" : "✗"}
							{clip.error && ` ${clip.error}`}
							{clip.ok && (
								<>
									{" "}
									{clip.seconds?.toFixed(2)} с, пик {clip.peak?.toFixed(3)}
									{clip.full === false && " · запас неполный"}
									{clip.waitedMs !== undefined &&
										` · ждали ${Math.round(clip.waitedMs)} мс`}{" "}
									<button type="button" onClick={() => play(clip)}>
										▶
									</button>{" "}
									<button
										type="button"
										onClick={() =>
											void save(async () => {
												const name = `Words EX ${mmss(clip.startMs)}.${clip.codec}`;
												await saveFile({
													name,
													bytes: fromBase64(clip.clip ?? ""),
												});
												return `Скачан файл ${name}`;
											})
										}
									>
										Скачать
									</button>
								</>
							)}
						</li>
					))}
				</ul>
			</section>
		);
	};

	return (
		<div class="audio-proto" data-testid="audio-proto">
			<h2>Запись звука для карточек</h2>
			<label class="option">
				Источник
				<select
					data-testid="proto-source"
					value={opts.source}
					onChange={(e) =>
						change({ source: e.currentTarget.value as ProtoOptions["source"] })
					}
				>
					<option value="tab">вкладка</option>
					<option value="tone">тон 440 Гц (проверка цепочки)</option>
				</select>
			</label>
			<label class="option">
				Сдвиг звука, мс
				<input
					type="number"
					step={10}
					data-testid="proto-shift"
					value={opts.shiftMs}
					onChange={(e) => change({ shiftMs: Number(e.currentTarget.value) })}
				/>
			</label>
			<button
				type="button"
				data-testid="proto-b"
				disabled={!steps.length || collecting}
				onClick={() => void runB()}
			>
				Собрать аудио ({steps.length} фраз)
			</button>
			{collecting && (
				<button
					type="button"
					onClick={() =>
						void send({ channel: PROTO_CHANNEL, op: "collect-stop" })
					}
				>
					Остановить
				</button>
			)}
			{state.collect && (
				<p data-testid="proto-collect">
					Собрано {state.collect.done} из {state.collect.total}, сбоев{" "}
					{state.collect.failed}
					{state.collect.finishedAt !== undefined &&
						`, за ${Math.round((state.collect.finishedAt - state.collect.startedAt) / 1000)} с`}
				</p>
			)}
			<button
				type="button"
				onClick={() => void browser.storage.session.remove(PROTO_CLIPS_KEY)}
			>
				Очистить журнал
			</button>
			{note && (
				<p role="status" data-testid="proto-note">
					{note}
				</p>
			)}
			{error && (
				<p class="warning" data-testid="proto-error">
					{error}
				</p>
			)}
			{section()}
		</div>
	);
}
