import { useState } from "preact/hooks";
import { youtubeUrlAt } from "../../adapters/platforms/video-url";
import { saveFile } from "../../adapters/words/download";
import {
	DEFAULT_KINDS,
	exportSubtitles,
	KIND_LABELS,
	type SubtitleKind,
} from "../../core/subtitles";
import { createDbClient } from "../../db/messages";

const db = createDbClient();

const KINDS = Object.keys(KIND_LABELS) as SubtitleKind[];

/** «Экспорт субтитров» (F11, F12): два SRT и Markdown одной кнопкой, любой вид — отдельно. */
export function ExportSubtitles({ videoKey }: { videoKey: string }) {
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState("");
	const [error, setError] = useState("");

	const run = async (kinds: readonly SubtitleKind[]) => {
		setNote("");
		setError("");
		setBusy(true);
		try {
			const { files, lines, translated } = await exportSubtitles(
				{
					store: db,
					save: saveFile,
					linkAt: (video, ms) =>
						video.platform === "youtube"
							? youtubeUrlAt(video.videoId, ms)
							: undefined,
				},
				videoKey,
				kinds,
			);
			const names = files.map((file) => file.name).join(", ");
			setNote(
				kinds.some((kind) => !kind.startsWith("words"))
					? `Скачаны ${names}. Перевод есть у ${translated} из ${lines} реплик.`
					: `Скачан ${names}.`,
			);
		} catch (e) {
			const reason = e instanceof Error ? e.message : String(e);
			setError(`Субтитры не сохранились: ${reason}.`);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div class="export" data-testid="subtitles">
			<button
				type="button"
				data-testid="subtitles-button"
				disabled={busy}
				onClick={() => void run(DEFAULT_KINDS)}
			>
				{busy ? "Собираю…" : "Экспорт субтитров"}
			</button>
			<details data-testid="subtitles-more">
				<summary>Отдельные файлы</summary>
				{KINDS.map((kind) => (
					<button
						key={kind}
						type="button"
						data-testid={`subtitles-${kind}`}
						disabled={busy}
						onClick={() => void run([kind])}
					>
						{KIND_LABELS[kind]}
					</button>
				))}
			</details>
			{note && (
				<p role="status" data-testid="subtitles-note">
					{note}
				</p>
			)}
			{error && (
				<p class="warning" data-testid="subtitles-error">
					{error}
				</p>
			)}
		</div>
	);
}
