import { useEffect, useState } from "preact/hooks";
import { onSettingsChange, WORDS_AT_KEY } from "../../adapters/settings";
import { timeCode, type WordRow, wordStatus } from "../../core/collection";
import { t } from "../../core/i18n";
import { createDbClient } from "../../db/messages";
import { Fold } from "./Fold";

const db = createDbClient();

/** Слова серии (F12, F6): правка значения и удаление. */
export function Words({ videoKey }: { videoKey: string }) {
	const [rows, setRows] = useState<WordRow[]>([]);
	// Растёт при каждой записи в `words`: слово сохранили на вкладке или значение пришло от LLM.
	const [tick, setTick] = useState(0);
	const [editing, setEditing] = useState<{ id: string; text: string } | null>(
		null,
	);

	useEffect(
		() => onSettingsChange([WORDS_AT_KEY], () => setTick((n) => n + 1)),
		[],
	);
	useEffect(() => {
		void db.wordsOf(videoKey).then(setRows);
	}, [videoKey, tick]);

	const save = () => {
		const text = editing?.text.trim();
		if (!editing || !text) return;
		void db.updateWord(editing.id, text);
		setEditing(null);
	};

	return (
		<Fold
			id="words"
			testId="words-title"
			title={t("Words", "Слова")}
			count={rows.length}
		>
			{!rows.length && (
				<p class="empty" data-testid="words-empty">
					{t(
						"No words yet: hover a word in the subtitles and press “+”.",
						"Слов пока нет: наведите на слово в субтитрах и нажмите «+».",
					)}
				</p>
			)}
			<ul class="words">
				{rows.map((row) => (
					<li key={row.id} data-testid="word-row">
						<b data-testid="word-term">{row.term}</b>{" "}
						<small data-testid="word-time">{timeCode(row.startMs)}</small>{" "}
						<small data-testid="word-status">{wordStatus(row)}</small>
						{editing?.id === row.id ? (
							<input
								data-testid="word-meaning-input"
								value={editing.text}
								ref={(el) => el?.focus()}
								onInput={(e) =>
									setEditing({ id: row.id, text: e.currentTarget.value })
								}
								onKeyDown={(e) => {
									if (e.key === "Enter") save();
									if (e.key === "Escape") setEditing(null);
								}}
							/>
						) : (
							<div data-testid="word-meaning">{row.meaning || "—"}</div>
						)}
						<small class="example">{row.example}</small>
						{row.exampleTranslation && (
							<small class="example">{row.exampleTranslation}</small>
						)}
						{editing?.id === row.id ? (
							<button
								type="button"
								data-testid="word-meaning-save"
								onClick={save}
							>
								{t("Save", "Сохранить")}
							</button>
						) : (
							<button
								type="button"
								data-testid="word-edit"
								onClick={() => setEditing({ id: row.id, text: row.meaning })}
							>
								{t("Edit", "Править")}
							</button>
						)}
						<button
							type="button"
							data-testid="word-delete"
							onClick={() => void db.deleteWord(row.id)}
						>
							{t("Delete", "Удалить")}
						</button>
					</li>
				))}
			</ul>
		</Fold>
	);
}
