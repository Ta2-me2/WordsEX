import type { ReadonlySignal } from "@preact/signals";
import { missingText, type Subtitles } from "../../episode-status";
import { plural, t } from "../../i18n";
import type { PracticeRunner } from "../runner";
import type { PracticeSettings, PracticeSettingsControl } from "../settings";

function statusText(subtitles: Subtitles, n: number): string {
	if (subtitles.kind === "waiting")
		return t("Looking for subtitles…", "Ищем субтитры…");
	if (subtitles.kind !== "track") return missingText(subtitles) ?? "";
	if (!n) return t("Nothing to write here", "Писать тут нечего");
	return `${n} ${plural(n, ["line", "lines"], ["фраза", "фразы", "фраз"])}`;
}

export function StartScreen({
	subtitles,
	asked,
	canBegin,
	runner,
	settings,
	asr,
	speechLang,
	onBegin,
}: {
	subtitles: ReadonlySignal<Subtitles>;
	asked: ReadonlySignal<number>;
	canBegin: ReadonlySignal<boolean>;
	runner: PracticeRunner;
	settings: PracticeSettingsControl;
	asr: boolean;
	speechLang?: string;
	onBegin(): void;
}) {
	const group = <K extends "level" | "hint" | "repeats">(
		name: K,
		label: string,
		options: [PracticeSettings[K], string][],
	) => (
		<fieldset>
			<legend>{label}</legend>
			{options.map(([value, text]) => (
				<button
					type="button"
					key={value}
					data-testid={`practice-${name}-${value}`}
					aria-pressed={settings.value.value[name] === value}
					onClick={() => settings.set({ [name]: value })}
				>
					{text}
				</button>
			))}
		</fieldset>
	);
	return (
		<>
			<div class="body">
				<p data-testid="practice-status">
					{statusText(subtitles.value, asked.value)}
				</p>
				{asr && (
					<p class="warn" data-testid="practice-warn-asr">
						{t(
							"Auto-generated subtitles: they can be wrong",
							"Автосубтитры: в них бывают ошибки",
						)}
					</p>
				)}
				{speechLang && !/^en(-|$)/i.test(speechLang) && (
					<p class="warn" data-testid="practice-warn-lang">
						{t(
							"They may not be singing in English",
							"Похоже, поют не по-английски",
						)}
					</p>
				)}
				{group("level", t("Words", "Слова"), [
					["all", t("All words", "Все слова")],
					["half", t("Half", "Половина")],
					["few", t("Few", "Несколько")],
				])}
				{group("hint", t("Hint", "Подсказка"), [
					["firstLetter", t("First letters", "Первые буквы")],
					["length", t("Word lengths", "Длина слов")],
					["none", t("Nothing", "Ничего")],
				])}
				{group("repeats", t("Repeated lines", "Повторы"), [
					["play", t("Play", "Звучат")],
					["type", t("Type", "Писать")],
				])}
			</div>
			<footer>
				{runner.ad.value && (
					<span>{t("Waiting for the ad to end…", "Ждём конца рекламы…")}</span>
				)}
				<button
					type="button"
					class="main"
					data-testid="practice-start"
					disabled={!canBegin.value}
					onClick={onBegin}
				>
					{t("Start", "Начать")}
				</button>
			</footer>
		</>
	);
}
