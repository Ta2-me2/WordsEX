import { useEffect, useState } from "preact/hooks";
import { browser } from "#imports";
import { fromBase64 } from "../../adapters/audio/pcm";
import {
	GESTURE_LABEL,
	HEARD_PEAK,
	readOptions,
	readRuns,
	SPIKE_CHANNEL,
	SPIKE_RUNS_KEY,
	type SpikeOptions,
	type SpikeRequest,
	type SpikeRun,
	spikePack,
	writeOptions,
} from "../../adapters/audio/spike";
import { saveFile } from "../../adapters/words/download";
import { createWordspackSink } from "../../adapters/words/wordspack-writer";
import { AudioProto } from "./AudioProto";
import { activeTabId } from "./Episode";

const sink = createWordspackSink({
	version: browser.runtime.getManifest().version,
});

const send = (req: SpikeRequest) =>
	browser.runtime.sendMessage(req).catch(() => undefined);

const time = (at: number) => new Date(at).toLocaleTimeString("ru-RU");

/** Вкладка «Звук»: спайк этапа 21, только в dev и сборке E2E. */
export function AudioSpike() {
	const [runs, setRuns] = useState<SpikeRun[]>([]);
	const [opts, setOpts] = useState<SpikeOptions>({
		seconds: 4,
		wav: false,
		icon: false,
	});
	const [note, setNote] = useState("");
	const [error, setError] = useState("");

	useEffect(() => {
		const load = () => void readRuns().then(setRuns);
		load();
		void readOptions().then(setOpts);
		const changed = () => {
			load();
			void readOptions().then(setOpts);
		};
		browser.storage.session.onChanged.addListener(changed);
		return () => browser.storage.session.onChanged.removeListener(changed);
	}, []);

	const change = (patch: Partial<SpikeOptions>) => {
		setOpts({ ...opts, ...patch });
		void writeOptions(patch);
	};

	const recordTab = async () => {
		const tabId = await activeTabId();
		if (tabId === null) return;
		// Сразу в обработчике клика: это и есть проверяемый жест.
		try {
			const streamId = await browser.tabCapture.getMediaStreamId({
				targetTabId: tabId,
			});
			await send({
				channel: SPIKE_CHANNEL,
				op: "capture",
				gesture: "panel",
				source: "tab",
				tabId,
				streamId,
			});
		} catch (e) {
			await send({
				channel: SPIKE_CHANNEL,
				op: "report",
				tabId,
				run: {
					at: Date.now(),
					gesture: "panel",
					source: "tab",
					ok: false,
					error: String(e),
				},
			});
		}
	};

	const TIMER_S = 30;
	const [countdown, setCountdown] = useState(0);

	// Запись без жеста: панель ждёт, потом просит фон захватить вкладку без `streamId`.
	// Пользователь в это время ничего не нажимает, так что фон зовёт `getMediaStreamId` сам.
	const recordLater = async () => {
		const tabId = await activeTabId();
		if (tabId === null || countdown > 0) return;
		for (let left = TIMER_S; left > 0; left--) {
			setCountdown(left);
			await new Promise((r) => setTimeout(r, 1000));
		}
		setCountdown(0);
		await send({
			channel: SPIKE_CHANNEL,
			op: "capture",
			gesture: "timer",
			source: "tab",
			tabId,
		});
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

	const stamp = (run: SpikeRun) =>
		new Date(run.at).toISOString().replace(/[:.]/g, "-");

	return (
		<div class="audio-spike" data-testid="audio-spike">
			<h2>Спайк звука (этап 21)</h2>
			<small>
				Горячая клавиша — Alt+Shift+A (chrome://extensions/shortcuts). В плеере:
				Alt+клик по кнопке Words EX — запись, Alt+Shift+клик — getDisplayMedia.
			</small>
			<label class="option">
				Длительность
				<select
					data-testid="spike-seconds"
					value={opts.seconds}
					onChange={(e) =>
						change({ seconds: Number(e.currentTarget.value) as 4 | 20 })
					}
				>
					<option value={4}>4 с</option>
					<option value={20}>20 с</option>
				</select>
			</label>
			<label class="option">
				<input
					type="checkbox"
					data-testid="spike-wav"
					checked={opts.wav}
					onChange={(e) => change({ wav: e.currentTarget.checked })}
				/>
				WAV вместо AAC
			</label>
			<label class="option">
				<input
					type="checkbox"
					data-testid="spike-icon"
					checked={opts.icon}
					onChange={(e) => {
						const on = e.currentTarget.checked;
						change({ icon: on });
						void send({ channel: SPIKE_CHANNEL, op: "icon", on });
					}}
				/>
				Клик по иконке записывает, а не открывает панель
			</label>
			<button
				type="button"
				data-testid="spike-panel"
				onClick={() => void recordTab()}
			>
				Записать вкладку
			</button>
			<button
				type="button"
				data-testid="spike-timer"
				disabled={countdown > 0}
				onClick={() => void recordLater()}
			>
				{countdown > 0
					? `Запись через ${countdown} с (не кликай)`
					: `Записать через ${TIMER_S} с, без клика`}
			</button>
			<button
				type="button"
				data-testid="spike-tone"
				onClick={() =>
					void send({
						channel: SPIKE_CHANNEL,
						op: "capture",
						gesture: "test",
						source: "tone",
					})
				}
			>
				Тон 440 Гц (проверка цепочки)
			</button>
			<button
				type="button"
				onClick={() => void browser.storage.session.remove(SPIKE_RUNS_KEY)}
			>
				Очистить журнал
			</button>
			{note && (
				<p role="status" data-testid="spike-note">
					{note}
				</p>
			)}
			{error && (
				<p class="warning" data-testid="spike-error">
					{error}
				</p>
			)}
			<ul>
				{runs.map((run) => (
					<li key={run.at} data-testid="spike-run">
						{time(run.at)} · {GESTURE_LABEL[run.gesture]} · {run.host || "—"} ·{" "}
						{run.ok ? "✓" : "✗"}
						{run.error && ` ${run.error}`}
						{run.ok && (
							<>
								{" "}
								{run.sampleRate} Гц, {run.seconds?.toFixed(2)} с, пик{" "}
								{run.peak?.toFixed(3)}, rms {run.rms?.toFixed(3)} ·{" "}
								{(run.peak ?? 0) >= HEARD_PEAK ? "звук есть" : "тишина"}
								{run.codec &&
									` · AAC ${run.aacSupported ? "да" : "нет"}, ${run.codec}, ${run.bytes} Б, ${run.encodeMs?.toFixed(0)} мс`}
							</>
						)}
						{run.clip && (
							<>
								{" "}
								<button
									type="button"
									data-testid="spike-clip"
									onClick={() =>
										void save(async () => {
											const name = `Words EX звук ${stamp(run)}.${run.codec}`;
											await saveFile({
												name,
												bytes: fromBase64(run.clip ?? ""),
											});
											return `Скачан файл ${name}`;
										})
									}
								>
									Скачать клип
								</button>{" "}
								<button
									type="button"
									data-testid="spike-pack"
									onClick={() =>
										void save(async () => {
											const file = sink.write(
												spikePack(run, fromBase64(run.clip ?? "")),
											);
											await saveFile(file);
											return `Скачан файл ${file.name}`;
										})
									}
								>
									Пакет для Words
								</button>
							</>
						)}
					</li>
				))}
			</ul>
			<AudioProto />
		</div>
	);
}
