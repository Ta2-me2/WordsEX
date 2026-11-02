import { useEffect, useState } from "preact/hooks";
import { browser } from "#imports";
import {
	onSettingsChange,
	PEEKS_AT_KEY,
	WORDS_AT_KEY,
} from "../../adapters/settings";
import { saveFile } from "../../adapters/words/download";
import { createWordspackSink } from "../../adapters/words/wordspack-writer";
import type { WordRow } from "../../core/collection";
import type { PeekRow } from "../../core/diary";
import { exportEpisode, exportLine, pickExport } from "../../core/export";
import { createDbClient } from "../../db/messages";

const db = createDbClient();
const sink = createWordspackSink({
	version: browser.runtime.getManifest().version,
});

/** «Экспорт в Words» (F9, F12): слова и фразы выбранной серии одним файлом. */
export function Export({ videoKey }: { videoKey: string }) {
	const [words, setWords] = useState<WordRow[]>([]);
	const [peeks, setPeeks] = useState<PeekRow[]>([]);
	const [all, setAll] = useState(false);
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState("");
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

	const fresh = pickExport(words, peeks);
	const every = pickExport(words, peeks, true);
	const pick = all ? every : fresh;
	const empty = !pick.words.length && !pick.peeks.length;
	const hasOld =
		every.words.length + every.peeks.length >
		fresh.words.length + fresh.peeks.length;

	const run = async () => {
		setNote("");
		setError("");
		setBusy(true);
		try {
			const file = await exportEpisode(
				{ store: db, sink, save: saveFile },
				videoKey,
				all,
			);
			setNote(`Скачан файл ${file.name}. В Words: Add Words → From Words.`);
			setAll(false);
		} catch (e) {
			const reason = e instanceof Error ? e.message : String(e);
			setError(`Файл не сохранился: ${reason}. Статус не изменён.`);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div class="export" data-testid="export">
			<button
				type="button"
				data-testid="export-button"
				disabled={busy || empty}
				onClick={() => void run()}
			>
				{busy ? "Собираю…" : "Экспорт в Words"}
			</button>
			<small data-testid="export-count">
				{empty
					? hasOld
						? "Нового нет"
						: "Пока нечего экспортировать"
					: exportLine(pick)}
			</small>
			{hasOld && (
				<label class="option">
					<input
						type="checkbox"
						data-testid="export-all"
						checked={all}
						onChange={(e) => setAll(e.currentTarget.checked)}
					/>
					Вместе с уже экспортированными
				</label>
			)}
			{note && (
				<p role="status" data-testid="export-note">
					{note}
				</p>
			)}
			{error && (
				<p class="warning" data-testid="export-error">
					{error}
				</p>
			)}
		</div>
	);
}
