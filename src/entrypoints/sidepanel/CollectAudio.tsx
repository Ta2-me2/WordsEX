import { useEffect, useState } from "preact/hooks";
import { browser } from "#imports";
import {
	AUDIO_CHANNEL,
	COLLECT_COMMAND,
	COLLECT_STATE_KEY,
	type CollectRequest,
	type CollectState,
	noRight,
	readAudioSource,
	readCollectState,
} from "../../adapters/audio/collect";
import {
	onSettingsChange,
	PEEKS_AT_KEY,
	WORDS_AT_KEY,
} from "../../adapters/settings";
import { audioPlan } from "../../core/audio-plan";
import { leftText } from "../../core/audio-prompt";
import type { WordRow } from "../../core/collection";
import type { PeekRow } from "../../core/diary";
import { plural, t } from "../../core/i18n";
import { createDbClient } from "../../db/messages";

const db = createDbClient();

const runPct = (s: { done: number; failed: number; total: number }) =>
	s.total ? Math.round(((s.done + s.failed) / s.total) * 100) : 0;

const send = (req: CollectRequest) =>
	browser.runtime.sendMessage(req) as Promise<
		{ ok: boolean; error?: string } | undefined
	>;

/** Текст про право на запись: без вызова расширения на странице `tabCapture` отказывает. */
const rightHint = (shortcut: string) =>
	t(
		`No permission to record audio. ${
			shortcut
				? `Press ${shortcut} on the video page`
				: "Assign a key to “Collect phrase audio for Words” in chrome://extensions/shortcuts and press it on the video page"
		} — collecting starts on its own. After a page reload — again.`,
		`Нет права на запись звука. ${
			shortcut
				? `Нажмите ${shortcut} на странице с видео`
				: "Назначьте клавишу «Collect phrase audio for Words» в chrome://extensions/shortcuts и нажмите её на странице с видео"
		} — сбор начнётся сам. После перезагрузки страницы — снова.`,
	);

/**
 * «Собрать аудио» (F8, F12): видео само прыгает по фразам серии, пока звук пишется. `tabId` —
 * вкладка с этой серией; нет — играть негде.
 */
export function CollectAudio({
	videoKey,
	tabId,
}: {
	videoKey: string;
	tabId: number | null;
}) {
	const [words, setWords] = useState<WordRow[]>([]);
	const [peeks, setPeeks] = useState<PeekRow[]>([]);
	const [state, setState] = useState<CollectState | undefined>();
	const [shortcut, setShortcut] = useState("");
	const [error, setError] = useState("");
	// Растёт при каждой записи в `words` и `peeks`.
	const [tick, setTick] = useState(0);

	useEffect(
		() =>
			onSettingsChange([WORDS_AT_KEY, PEEKS_AT_KEY], () =>
				setTick((n) => n + 1),
			),
		[],
	);
	useEffect(() => {
		void db.wordsOf(videoKey).then(setWords);
		void db.peeksOf(videoKey).then(setPeeks);
	}, [videoKey, tick]);
	useEffect(() => {
		const load = () => void readCollectState().then(setState);
		load();
		const changed = (changes: Record<string, unknown>) => {
			if (COLLECT_STATE_KEY in changes) load();
		};
		browser.storage.session.onChanged.addListener(changed);
		return () => browser.storage.session.onChanged.removeListener(changed);
	}, []);
	useEffect(() => {
		void browser.commands
			.getAll()
			.then((all) =>
				setShortcut(
					all.find((command) => command.name === COLLECT_COMMAND)?.shortcut ??
						"",
				),
			);
	}, []);

	const missing = audioPlan(words, peeks).length;
	const mine = state?.videoKey === videoKey ? state : undefined;
	const running = !!state && state.finishedAt === undefined;
	const shownError = error || mine?.error || "";

	const run = async () => {
		setError("");
		if (tabId === null) return;
		try {
			// Сразу в обработчике клика: право на захват даёт вызов расширения на странице.
			const streamId =
				(await readAudioSource()) === "tab"
					? await browser.tabCapture.getMediaStreamId({ targetTabId: tabId })
					: undefined;
			const answer = await send({
				channel: AUDIO_CHANNEL,
				op: "collect",
				tabId,
				...(streamId && { streamId }),
			});
			if (!answer?.ok)
				setError(
					answer?.error ?? t("the background didn’t answer", "фон не ответил"),
				);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	};

	return (
		<div class="collect" data-testid="collect">
			<button
				type="button"
				data-testid="collect-button"
				disabled={tabId === null || !missing || running}
				title={
					tabId === null
						? t("Open this episode in a tab", "Откройте эту серию на вкладке")
						: undefined
				}
				onClick={() => void run()}
			>
				{t("Collect audio", "Собрать аудио")}
			</button>
			<small data-testid="collect-missing">
				{missing
					? t(`No audio: ${missing}`, `Без звука: ${missing}`)
					: t("Every phrase has audio", "У всех фраз есть звук")}
			</small>
			<small data-testid="collect-hint">
				{t(
					"Plays each phrase with the tab muted, then sends the audio to Words.",
					"Проиграет фразы без звука вкладки и отправит аудио в Words.",
				)}
			</small>
			{mine && mine.finishedAt === undefined && (
				// Ход записи (27j) — как в плашке на странице: доля фраз и сколько примерно осталось.
				<div class="collect-run" data-testid="collect-run">
					<div
						class="bar"
						role="progressbar"
						aria-valuemin={0}
						aria-valuemax={100}
						aria-valuenow={runPct(mine)}
					>
						<div class="fill" style={{ width: `${runPct(mine)}%` }} />
					</div>
					<small data-testid="collect-left">
						{`${mine.done + mine.failed} ${t("of", "из")} ${mine.total} ${plural(mine.total, ["phrase", "phrases"], ["фразы", "фраз", "фраз"])}`}
						{mine.leftMs !== undefined && ` · ${leftText(mine.leftMs)}`}
					</small>
				</div>
			)}
			{mine && (
				<p role="status" data-testid="collect-progress">
					{t(
						`Collected ${mine.done} of ${mine.total}, failed ${mine.failed}`,
						`Собрано ${mine.done} из ${mine.total}, сбоев ${mine.failed}`,
					)}
					{mine.finishedAt !== undefined &&
						t(
							`, in ${Math.round((mine.finishedAt - mine.startedAt) / 1000)} s`,
							`, за ${Math.round((mine.finishedAt - mine.startedAt) / 1000)} с`,
						)}
				</p>
			)}
			{running && state?.videoKey === videoKey && (
				<button
					type="button"
					data-testid="collect-stop"
					onClick={() =>
						void send({ channel: AUDIO_CHANNEL, op: "collect-stop" })
					}
				>
					{t("Stop", "Остановить")}
				</button>
			)}
			{shownError && (
				<p class="warning" data-testid="collect-error">
					{noRight(shownError) ? rightHint(shortcut) : shownError}
				</p>
			)}
		</div>
	);
}
