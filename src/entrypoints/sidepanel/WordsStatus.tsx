import { useEffect, useState } from "preact/hooks";
import {
	BRIDGE_KEY,
	extensionSettings,
	KNOWN_KEY,
	onSettingsChange,
} from "../../adapters/settings";
import { requestBridgeSync } from "../../adapters/words/bridge-client";
import wordsLogo from "../../assets/logo-96.png";
import { intlLang, t } from "../../core/i18n";
import { isKnownSummary, type KnownSummary } from "../../core/known";
import type { BridgeLink } from "../../core/known-sync";

const settings = extensionSettings();

/** Где взять Words, если его нет (решение пользователя 21.12.2026): репозиторий приложения. */
export const WORDS_URL = "https://github.com/Ta2-me2/Words";

const isLink = (v: unknown): v is BridgeLink =>
	typeof v === "object" && v !== null && "link" in v;

/**
 * Связь с Words (F10, 27g) — одна строка: связано и сколько слов горит зелёным, или нет связи и
 * как её включить. Мост сверяется сам; импорт файлом из интерфейса убран (решение пользователя
 * 09.11.2026).
 */
export function WordsStatus() {
	const [summary, setSummary] = useState<KnownSummary | null>(null);
	const [link, setLink] = useState<BridgeLink | null>(null);

	useEffect(() => {
		const read = () => {
			void settings.get(KNOWN_KEY).then((v) => {
				setSummary(isKnownSummary(v) ? v : null);
			});
			void settings.get(BRIDGE_KEY).then((v) => setLink(isLink(v) ? v : null));
		};
		read();
		// Открыли панель — повод сверить слова с Words (этап М3).
		void requestBridgeSync();
		return onSettingsChange([KNOWN_KEY, BRIDGE_KEY], read);
	}, []);

	const linked = link?.link === "linked";
	const count = summary ? summary.words + summary.expressions : 0;
	const words = count.toLocaleString(intlLang());
	return (
		<section data-testid="known">
			<div class="group">
				<div class="row">
					<img class="provider-icon" src={wordsLogo} alt="" />
					<span class="row-title">Words</span>
					<span
						class="value"
						data-testid="known-status"
						data-linked={linked ? "" : undefined}
					>
						{linked
							? summary
								? t("Connected · {words} words", { words })
								: t("Connected")
							: link?.link === "error"
								? t("Error")
								: t("Not connected")}
					</span>
					{/* Не связано и Words, похоже, нет — «Install» ведёт туда, где его взять. */}
					{!link || link.link === "absent" ? (
						<a
							class="button"
							href={WORDS_URL}
							target="_blank"
							rel="noreferrer"
							data-testid="words-install"
						>
							{t("Install|Words")}
						</a>
					) : (
						<span
							class={linked ? "key-state ok" : "key-state no"}
							data-testid="known-state"
						>
							{linked ? "✓" : "✕"}
						</span>
					)}
				</div>
			</div>
			{link?.link === "error" ? (
				<p class="footnote warning-text" data-testid="bridge-error">
					{t("Words didn’t return words: ")}
					{link.error}
				</p>
			) : (
				!linked && (
					<p class="footnote" data-testid="bridge-hint">
						{link?.link === "no-library"
							? t("Open Words on this Mac once.")
							: t(
									"In Words: Settings → General → Connect Browser. Your words will glow green in subtitles.",
								)}
					</p>
				)
			)}
		</section>
	);
}
