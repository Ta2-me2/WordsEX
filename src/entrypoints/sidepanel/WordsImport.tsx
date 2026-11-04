import { useEffect, useRef, useState } from "preact/hooks";
import {
	extensionSettings,
	KNOWN_KEY,
	onSettingsChange,
} from "../../adapters/settings";
import { readKnownPack } from "../../adapters/words/wordspack-reader";
import { type KnownSummary, knownTerms } from "../../core/known";
import { createDbClient } from "../../db/messages";

const db = createDbClient();
const settings = extensionSettings();

const isSummary = (v: unknown): v is KnownSummary =>
	typeof v === "object" && v !== null && "file" in v && "words" in v;

/** «Слова из Words» (F10, F12): импорт `.wordspack` для подсветки известных слов. */
export function WordsImport() {
	const [summary, setSummary] = useState<KnownSummary | null>(null);
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState("");
	const [error, setError] = useState("");
	const input = useRef<HTMLInputElement>(null);

	useEffect(() => {
		void settings.get(KNOWN_KEY).then((v) => {
			if (isSummary(v)) setSummary(v);
		});
		return onSettingsChange([KNOWN_KEY], () => {
			void settings.get(KNOWN_KEY).then((v) => {
				if (isSummary(v)) setSummary(v);
			});
		});
	}, []);

	const pick = async (el: HTMLInputElement) => {
		const file = el.files?.[0];
		// Тот же файл при «Обновить» должен снова дать событие.
		el.value = "";
		if (!file) return;
		setNote("");
		setError("");
		setBusy(true);
		try {
			const bytes = new Uint8Array(await file.arrayBuffer());
			const terms = knownTerms(readKnownPack(bytes));
			await db.importKnown(terms, file.name);
			setNote(
				`Готово: слов ${terms.words.length}, выражений ${terms.expressions.length}`,
			);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	return (
		<section class="known" data-testid="known">
			<h2>Слова из Words</h2>
			<small data-testid="known-status">
				{summary
					? `Слов: ${summary.words}, выражений: ${summary.expressions}. Файл ${summary.file}, ${new Date(summary.at).toLocaleDateString("ru")}`
					: "Ещё не загружено. Слова из Words будут гореть в субтитрах зелёным"}
			</small>
			<button
				type="button"
				data-testid="known-button"
				disabled={busy}
				onClick={() => input.current?.click()}
			>
				{busy ? "Читаю…" : summary ? "Обновить" : "Выбрать .wordspack"}
			</button>
			<input
				ref={input}
				type="file"
				accept=".wordspack,application/zip"
				hidden
				data-testid="known-file"
				onChange={(e) => void pick(e.currentTarget)}
			/>
			<small>
				Экспорт в Words: профиль English, снимите галочки Photographs и
				Recordings — иначе файл огромный. Words при импорте не меняется; новый
				файл заменяет прежний список.
			</small>
			{note && (
				<p role="status" data-testid="known-note">
					{note}
				</p>
			)}
			{error && (
				<p class="warning" data-testid="known-error">
					{error}
				</p>
			)}
		</section>
	);
}
