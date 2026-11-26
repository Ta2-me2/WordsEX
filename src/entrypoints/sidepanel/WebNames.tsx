import { useState } from "preact/hooks";
import { t } from "../../core/i18n";
import { deckFullName } from "../../core/outbox";
import { type NamesError, parseNames } from "../../core/video";
import { createDbClient } from "../../db/messages";
import type { VideoRow } from "../../db/schema";
import { Fold } from "./Fold";

// «Название в Words» для видео на любом сайте (этап Л6, DECISIONS п. 231): разбор заголовка страницы
// ошибается — сериал, сезон, серию и название можно поправить. По ним называются колоды Words и
// имена файлов экспорта. Правку `openVideo` больше не затирает.

const db = createDbClient();

const errorText = (error: NamesError): string =>
	({
		"need-title": t("Enter the title", "Введите название"),
		"need-episode": t("Enter the episode number", "Введите номер серии"),
		"bad-number": t("Season and episode are numbers", "Сезон и серия — числа"),
	})[error];

const num = (n: number | undefined) => (n === undefined ? "" : String(n));

export function WebNames({
	video,
	onSaved,
}: {
	video: VideoRow;
	onSaved: () => void;
}) {
	const [form, setForm] = useState({
		show: video.show ?? "",
		season: num(video.season),
		episode: num(video.episode),
		title: video.title,
	});
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	const parsed = parseNames(form);
	const changed =
		parsed.ok &&
		(parsed.names.title !== video.title ||
			parsed.names.show !== video.show ||
			parsed.names.season !== video.season ||
			parsed.names.episode !== video.episode);
	const deck = parsed.ok
		? t("Deck: ", "Колода: ") +
			deckFullName({
				...video,
				title: parsed.names.title,
				show: parsed.names.show,
				season: parsed.names.season,
				episode: parsed.names.episode,
			})
		: errorText(parsed.error);

	const field =
		(name: keyof typeof form) => (e: { currentTarget: HTMLInputElement }) => {
			setForm({ ...form, [name]: e.currentTarget.value });
			setError("");
		};

	const save = async () => {
		if (!parsed.ok) return;
		setBusy(true);
		setError("");
		try {
			await db.renameVideo(video.key, parsed.names);
			onSaved();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	return (
		<section class="web-names" data-testid="web-names">
			<Fold
				id="web-names"
				title={t("Name in Words", "Название в Words")}
				count={0}
				testId="web-names-head"
			>
				<label class="field">
					{t("Show", "Сериал")}
					<input
						data-testid="web-names-show"
						value={form.show}
						onInput={field("show")}
					/>
				</label>
				<div class="web-names-row">
					<label class="field">
						{t("Season", "Сезон")}
						<input
							data-testid="web-names-season"
							inputMode="numeric"
							value={form.season}
							onInput={field("season")}
						/>
					</label>
					<label class="field">
						{t("Episode", "Серия")}
						<input
							data-testid="web-names-episode"
							inputMode="numeric"
							value={form.episode}
							onInput={field("episode")}
						/>
					</label>
				</div>
				<label class="field">
					{t("Title", "Название")}
					<input
						data-testid="web-names-title"
						value={form.title}
						onInput={field("title")}
					/>
					<small>{t("For a movie", "Для фильма")}</small>
				</label>
				<p class="deck" data-testid="web-names-deck">
					{deck}
				</p>
				<button
					type="button"
					data-testid="web-names-save"
					disabled={!changed || busy}
					onClick={() => void save()}
				>
					{t("Save", "Сохранить")}
				</button>
				<small>
					{t(
						"Words already sent keep their deck.",
						"Слова, уже ушедшие в Words, останутся в своей колоде.",
					)}
				</small>
				{error && (
					<p class="error" data-testid="web-names-error">
						{error}
					</p>
				)}
			</Fold>
		</section>
	);
}
