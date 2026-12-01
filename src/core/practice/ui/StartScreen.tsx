import type { ReadonlySignal } from "@preact/signals";
import { missingText, type Subtitles } from "../../episode-status";
import { plural, t } from "../../i18n";
import type { PracticeTranslation } from "../line";
import type { PracticeRow, Resume } from "../memory";
import { LONG_GAME, ROUND_SIZE } from "../phrases";
import type { PracticeRunner } from "../runner";
import type { PracticeSettings, PracticeSettingsControl } from "../settings";
import { type Muted, NO_MUTED } from "../sounds";
import { TranslateAsk } from "./TranslateAsk";

function statusText(subtitles: Subtitles, ready: boolean, n: number): string {
	// Число строк — сигнал, что можно жать Return: до чтения памяти его не показываем.
	if (subtitles.kind === "waiting" || (subtitles.kind === "track" && !ready))
		return t("Looking for subtitles…", "Ищем субтитры…");
	if (subtitles.kind !== "track") return missingText(subtitles) ?? "";
	if (!n) return t("Nothing to write here", "Писать тут нечего");
	const lines = `${n} ${plural(n, ["line", "lines"], ["фраза", "фразы", "фраз"])}`;
	if (n <= LONG_GAME) return lines;
	return `${lines}, ${t(`${ROUND_SIZE} at a time`, `по ${ROUND_SIZE}`)}`;
}

/** `1:23`, от часа — `1:02:03`. */
export function clockText(ms: number): string {
	const seconds = Math.floor(ms / 1000);
	const two = (n: number) => String(n % 60).padStart(2, "0");
	const minutes = Math.floor(seconds / 60);
	const hours = Math.floor(minutes / 60);
	return hours
		? `${hours}:${two(minutes)}:${two(seconds)}`
		: `${minutes}:${two(seconds)}`;
}

function continueText({ to, target, left }: Resume): string {
	if (to === "clip" && target !== null)
		return t(`Continue from ${target + 1}`, `Продолжить с ${target + 1}`);
	if (to === "missed")
		return t(`Continue missed · ${left}`, `Продолжить ошибки · ${left}`);
	return t("Back to results", "К итогам");
}

export function StartScreen({
	subtitles,
	asked,
	canBegin,
	runner,
	settings,
	asr,
	speechLang,
	here,
	ready,
	resume,
	row,
	translation,
	onMuted,
	onAnswered,
	onContinue,
	onBegin,
	onHere,
}: {
	subtitles: ReadonlySignal<Subtitles>;
	asked: ReadonlySignal<number>;
	canBegin: ReadonlySignal<boolean>;
	runner: PracticeRunner;
	settings: PracticeSettingsControl;
	asr: boolean;
	speechLang?: string;
	here: ReadonlySignal<number | null>;
	resume: ReadonlySignal<Resume | null>;
	ready: ReadonlySignal<boolean>;
	row: ReadonlySignal<PracticeRow | null>;
	translation: PracticeTranslation;
	onMuted(muted: Muted): void;
	/** Нажали кнопку вопроса о переводе: её под фокусом больше нет. */
	onAnswered(): void;
	onContinue(): void;
	onBegin(): void;
	onHere(): void;
}) {
	const group = <K extends "level" | "hint" | "repeats">(
		name: K,
		label: string,
		options: [PracticeSettings[K], string][],
	) => (
		<fieldset class="setting" aria-label={label}>
			<span class="label">{label}</span>
			<div class="options">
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
			</div>
		</fieldset>
	);
	const saved = resume.value;
	const moved = runner.moved.value && here.value !== null;
	const best = row.value?.best;
	const muted = row.value?.muted ?? NO_MUTED;
	const back = (list: "words" | "lines") =>
		muted[list].map((item) => (
			<button
				type="button"
				key={`${list}:${item}`}
				class="chip"
				data-testid="practice-unmute"
				title={t("Ask it again", "Снова спрашивать")}
				onClick={() =>
					onMuted({
						...muted,
						[list]: muted[list].filter((other) => other !== item),
					})
				}
			>
				{item} ↩
			</button>
		));
	const status = statusText(subtitles.value, ready.value, asked.value);
	// «25 lines»: число — крупно.
	const count = /^\d+/.exec(status)?.[0];
	const percent = Math.round((best ?? 0) * 100);
	const from = here.value !== null && (
		<button
			type="button"
			class={moved ? "main" : undefined}
			data-testid="practice-here"
			onClick={onHere}
		>
			{moved ? t("Start from", "Начать с") : t("From", "С")}{" "}
			{clockText(here.value)}
		</button>
	);
	return (
		<>
			<div class="body">
				<div class="leads">
					<p class={count ? "lead" : undefined} data-testid="practice-status">
						{count ? (
							<>
								<b>{count}</b>
								{status.slice(count.length)}
							</>
						) : (
							status
						)}
					</p>
					{best !== undefined && (
						<p class="lead best" data-testid="practice-best">
							{t("Best ", "Лучший результат ")}
							<b>{percent}%</b>
						</p>
					)}
				</div>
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
				{subtitles.value.kind === "track" && (
					<TranslateAsk translation={translation} onDone={onAnswered} />
				)}
				<div class="settings">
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
					{muted.words.length + muted.lines.length > 0 && (
						<div class="setting" data-testid="practice-muted">
							<span class="label">{t("Skipped here", "Убрано здесь")}</span>
							<div class="chips">
								{back("words")}
								{back("lines")}
							</div>
						</div>
					)}
				</div>
			</div>
			<footer>
				{runner.ad.value && (
					<span>{t("Waiting for the ad to end…", "Ждём конца рекламы…")}</span>
				)}
				{moved && from}
				{saved && (
					<button
						type="button"
						class={moved ? undefined : "main"}
						data-testid="practice-continue"
						onClick={onContinue}
					>
						{continueText(saved)}
					</button>
				)}
				<button
					type="button"
					class={saved || moved ? undefined : "main"}
					data-testid="practice-start"
					disabled={!canBegin.value}
					onClick={onBegin}
				>
					{saved
						? t("Start over", "Начать заново")
						: moved
							? t("From the beginning", "С начала")
							: t("Start", "Начать")}
				</button>
				{!moved && from}
			</footer>
		</>
	);
}
