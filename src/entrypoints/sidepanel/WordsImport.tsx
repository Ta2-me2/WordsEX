import { useEffect, useRef, useState } from "preact/hooks";
import {
	BRIDGE_KEY,
	extensionSettings,
	KNOWN_KEY,
	onSettingsChange,
} from "../../adapters/settings";
import { requestBridgeSync } from "../../adapters/words/bridge-client";
import { readKnownPack } from "../../adapters/words/wordspack-reader";
import {
	isKnownSummary,
	type KnownSummary,
	knownTerms,
} from "../../core/known";
import type { BridgeLink } from "../../core/known-sync";
import { createDbClient } from "../../db/messages";

const db = createDbClient();
const settings = extensionSettings();

const isLink = (v: unknown): v is BridgeLink =>
	typeof v === "object" && v !== null && "link" in v;

/** «Слова из Words» (F10, F12): мост к Words, запасной путь — `.wordspack` файлом. */
export function WordsImport() {
	const [summary, setSummary] = useState<KnownSummary | null>(null);
	const [link, setLink] = useState<BridgeLink | null>(null);
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState("");
	const [error, setError] = useState("");
	const input = useRef<HTMLInputElement>(null);

	useEffect(() => {
		const read = () => {
			void settings.get(KNOWN_KEY).then((v) => {
				if (isKnownSummary(v)) setSummary(v);
			});
			void settings.get(BRIDGE_KEY).then((v) => setLink(isLink(v) ? v : null));
		};
		read();
		// Открыли панель — повод сверить слова с Words (этап М3).
		void requestBridgeSync();
		return onSettingsChange([KNOWN_KEY, BRIDGE_KEY], read);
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

	const linked = link?.link === "linked";
	const counts = summary
		? `слов ${summary.words}, выражений ${summary.expressions}`
		: "";
	const status = linked
		? `Связано с Words · ${counts || "слова загружаются…"}`
		: summary
			? summary.changedAt
				? `Слов: ${summary.words}, выражений: ${summary.expressions}. Из Words, ${new Date(summary.at).toLocaleDateString("ru")}`
				: `Слов: ${summary.words}, выражений: ${summary.expressions}. Файл ${summary.file}, ${new Date(summary.at).toLocaleDateString("ru")}`
			: "Ещё не загружено. Слова из Words будут гореть в субтитрах зелёным";

	return (
		<section class="known" data-testid="known">
			<h2>Слова из Words</h2>
			<small data-testid="known-status">{status}</small>
			{linked ? (
				<small>
					Список обновляется сам: при открытии видео, возврате на вкладку и
					открытии панели.
				</small>
			) : (
				<>
					{link?.link === "error" ? (
						<p class="warning" data-testid="bridge-error">
							Words не отдал слова: {link.error}
							{summary && " Подсвечиваются слова из прошлой загрузки."}
						</p>
					) : (
						<small data-testid="bridge-hint">
							{link?.link === "no-library"
								? "Words ещё не открывали на этом Mac: откройте его один раз."
								: "Есть Words? В Words откройте Settings → General → Connect Browser — слова будут приходить сами, без файла."}
						</small>
					)}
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
						Recordings — иначе файл огромный. Words при импорте не меняется;
						новый файл заменяет прежний список.
					</small>
				</>
			)}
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
