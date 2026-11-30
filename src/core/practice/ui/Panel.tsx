import type { ReadonlySignal } from "@preact/signals";
import { missingText, type Subtitles } from "../../episode-status";
import { plural, t } from "../../i18n";

function statusText(subtitles: Subtitles): string {
	if (subtitles.kind === "waiting")
		return t("Looking for subtitles…", "Ищем субтитры…");
	if (subtitles.kind !== "track") return missingText(subtitles) ?? "";
	const n = subtitles.cues;
	return `${n} ${plural(n, ["line", "lines"], ["фраза", "фразы", "фраз"])}`;
}

/** Панель игры под видео (F16): пока название, субтитры и выход. */
export function Panel({
	title,
	subtitles,
	onStop,
}: {
	title: string;
	subtitles: ReadonlySignal<Subtitles>;
	onStop(): void;
}) {
	return (
		<>
			<header>
				<h1>{title}</h1>
				<button type="button" data-testid="practice-stop" onClick={onStop}>
					{t("Stop", "Выйти")}
				</button>
			</header>
			<p data-testid="practice-status">{statusText(subtitles.value)}</p>
		</>
	);
}
