import { useEffect, useState } from "preact/hooks";
import { sendReplay } from "../../adapters/replay";
import { onSettingsChange, PEEKS_AT_KEY } from "../../adapters/settings";
import { timeCode, wordStatus } from "../../core/collection";
import type { PeekRow } from "../../core/diary";
import { createDbClient } from "../../db/messages";
import { playClip } from "./play";

const db = createDbClient();

/** Дневник «не расслышал» (F7, F12). `replayTab` — вкладка с этой серией; нет — играть негде. */
export function Peeks({
	videoKey,
	replayTab,
}: {
	videoKey: string;
	replayTab: number | null;
}) {
	const [rows, setRows] = useState<PeekRow[]>([]);
	// Растёт при каждой записи в `peeks`.
	const [tick, setTick] = useState(0);

	useEffect(
		() => onSettingsChange([PEEKS_AT_KEY], () => setTick((n) => n + 1)),
		[],
	);
	useEffect(() => {
		void db.peeksOf(videoKey).then(setRows);
	}, [videoKey, tick]);

	// Есть записанный клип — играем его, видео не трогаем; нет — перематываем страницу.
	const play = async (row: PeekRow) => {
		const clip = row.audioKey ? await db.audioClip(row.audioKey) : null;
		if (clip) return playClip(clip).catch(() => undefined);
		if (replayTab !== null) sendReplay(replayTab, videoKey, row.startMs);
	};

	return (
		<>
			<h3 data-testid="peeks-title">
				Не расслышал{rows.length ? ` (${rows.length})` : ""}
			</h3>
			{!rows.length && (
				<p class="empty" data-testid="peeks-empty">
					Фраз пока нет: в режиме «на слух» вернитесь к фразе клавишей ←.
				</p>
			)}
			<ul class="words peeks">
				{rows.map((row) => (
					<li key={row.key} data-testid="peek-row">
						<input
							type="checkbox"
							aria-label="В экспорт"
							data-testid="peek-selected"
							checked={row.selected}
							onChange={(e) =>
								void db.setPeekSelected(row.key, e.currentTarget.checked)
							}
						/>
						<small data-testid="peek-time">{timeCode(row.startMs)}</small>{" "}
						{row.audioKey && <small data-testid="peek-audio">♪ </small>}
						<small data-testid="peek-count">×{row.count}</small>
						{row.exportedAt !== undefined && (
							<>
								{" "}
								<small data-testid="peek-status">{wordStatus(row)}</small>
							</>
						)}
						<div class="peek-text" data-testid="peek-text">
							{row.text}
						</div>
						<button
							type="button"
							data-testid="peek-play"
							disabled={replayTab === null && !row.audioKey}
							title={
								replayTab === null && !row.audioKey
									? "Откройте эту серию и включите Words EX"
									: undefined
							}
							onClick={() => void play(row)}
						>
							Проиграть
						</button>
					</li>
				))}
			</ul>
		</>
	);
}
