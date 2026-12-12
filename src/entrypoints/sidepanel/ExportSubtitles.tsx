import { useEffect, useState } from "preact/hooks";
import { youtubeUrlAt } from "../../adapters/platforms/video-url";
import { saveFile } from "../../adapters/words/download";
import { meaningsLang, t, uiLang } from "../../core/i18n";
import type { LangCode } from "../../core/languages";
import {
	exportSubtitles,
	fileSuffix,
	type SubtitleKind,
	type TextPart,
	translationLabel,
} from "../../core/subtitles";
import { fileBase } from "../../core/video";
import { createDbClient } from "../../db/messages";

const db = createDbClient();

type Format = "srt" | "md" | "txt" | "words";
// Оригинал, оба, перевод (Я8b): вместо прежних `en`, `en-ru`, `ru`.
type Lang = TextPart;
type List = "all" | "new";

interface Choice {
	format: Format;
	lang: Lang;
	list: List;
}

const DEFAULT_CHOICE: Choice = { format: "srt", lang: "both", list: "all" };
/** Выбор, запомненный до Я8b. */
const OLD_LANGS: Record<string, Lang> = {
	en: "orig",
	"en-ru": "both",
	ru: "tr",
};
const CHOICE_KEY = "words-ex:subtitles-export";

/** Языки формата: у SRT перевода отдельно нет, у Markdown и списка слов выбора нет. */
const LANGS: Record<Format, readonly Lang[]> = {
	srt: ["orig", "both"],
	md: [],
	txt: ["orig", "both", "tr"],
	words: [],
};

export function kindOf({ format, lang, list }: Choice): SubtitleKind {
	if (format === "md") return "md";
	if (format === "words") return list === "new" ? "words-new" : "words-all";
	const langs = LANGS[format];
	const pick = langs.includes(lang) ? lang : "both";
	return `${format}-${pick}` as SubtitleKind;
}

const FORMATS = (): { id: Format; label: string; about: string }[] => [
	{
		id: "srt",
		label: "SRT",
		about: t(
			"Subtitles for a video player — VLC, IINA, QuickTime.",
			"Субтитры для плеера — VLC, IINA, QuickTime.",
		),
	},
	{
		id: "md",
		label: "Markdown",
		about: t(
			"The episode as a script: every line with its translation and time.",
			"Серия сценарием: каждая реплика с переводом и временем.",
		),
	},
	{
		id: "txt",
		label: t("Text", "Текст"),
		about: t(
			"Plain text of the episode, without timing.",
			"Простой текст серии, без таймингов.",
		),
	},
	{
		id: "words",
		label: t("Words", "Слова"),
		about: t(
			"Green words of the episode with meanings, one per line.",
			"Зелёные слова серии со значениями, по одному в строке.",
		),
	},
];

// «Перевод» — на языке значений (27h, Я4a-2): язык по имени, совпал с языком дорожки — простой.
const LANG_LABELS = (trackLang: LangCode): Record<Lang, string> => ({
	orig: t("Original", "Оригинал"),
	both: t("Both", "Оба"),
	tr: translationLabel(meaningsLang.value, trackLang, uiLang.value),
});

function readChoice(): Choice {
	try {
		const raw = JSON.parse(localStorage.getItem(CHOICE_KEY) ?? "null");
		const choice = { ...DEFAULT_CHOICE, ...(raw ?? {}) } as Choice;
		const lang = OLD_LANGS[choice.lang] ?? choice.lang;
		return { ...choice, lang };
	} catch {
		return DEFAULT_CHOICE;
	}
}

/** Сегменты на радиокнопках, как в «Настройках». */
function Seg<T extends string>({
	name,
	value,
	options,
	onChange,
}: {
	name: string;
	value: T;
	options: { id: T; label: string }[];
	onChange(value: T): void;
}) {
	return (
		<div class="seg" role="radiogroup">
			{options.map((o) => (
				<label key={o.id}>
					<input
						type="radio"
						name={name}
						value={o.id}
						data-testid={`${name}-${o.id}`}
						checked={value === o.id}
						onChange={() => onChange(o.id)}
					/>
					<span>{o.label}</span>
				</label>
			))}
		</div>
	);
}

/**
 * «Экспорт субтитров» (F11, F12; вид 27g): формат и язык — сегментами, под форматом — что это за
 * файл, ниже — его имя. Одна кнопка «Скачать». Выбор панель помнит.
 */
export function ExportSubtitles({
	videoKey,
	revision = 0,
	shown,
}: {
	videoKey: string;
	/** Растёт после правки названия (Л6): имя файла перечитывается. */
	revision?: number;
	/** Язык дорожки, которую вкладка показывает сейчас (Я8b); у серии из списка — нет. */
	shown?: LangCode | undefined;
}) {
	const [choice, setChoice] = useState<Choice>(readChoice);
	const [base, setBase] = useState("");
	const [trackLang, setTrackLang] = useState<LangCode>(shown ?? "en");
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState("");
	const [error, setError] = useState("");

	useEffect(() => {
		void db.getVideo(videoKey).then((video) => {
			setBase(video ? fileBase(video) : "");
		});
	}, [videoKey, revision]);
	// Язык дорожки экспорта (Я8b): оригинал в имени файла.
	useEffect(() => {
		if (shown) setTrackLang(shown);
		void db.subtitlesLang?.(videoKey, shown).then(setTrackLang);
	}, [videoKey, shown]);

	const choose = (patch: Partial<Choice>) => {
		const next = { ...choice, ...patch };
		setChoice(next);
		setNote("");
		setError("");
		try {
			localStorage.setItem(CHOICE_KEY, JSON.stringify(next));
		} catch {
			// Не запомним — не беда.
		}
	};

	const kind = kindOf(choice);
	const format = FORMATS().find((f) => f.id === choice.format);
	const langs = LANGS[choice.format];

	const run = async () => {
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
				[kind],
				shown,
			);
			const names = files.map((file) => file.name).join(", ");
			setNote(
				choice.format === "words"
					? t(`Downloaded ${names}.`, `Скачан ${names}.`)
					: t(
							`Downloaded ${names}. ${translated} of ${lines} lines are translated.`,
							`Скачан ${names}. Перевод есть у ${translated} из ${lines} реплик.`,
						),
			);
		} catch (e) {
			const reason = e instanceof Error ? e.message : String(e);
			setError(
				t(
					`Subtitles weren’t saved: ${reason}.`,
					`Субтитры не сохранились: ${reason}.`,
				),
			);
		} finally {
			setBusy(false);
		}
	};

	return (
		<section class="subtitles-export" data-testid="subtitles">
			<h3>{t("Export Subtitles", "Экспорт субтитров")}</h3>
			<div class="group">
				<div class="row">
					<span>{t("Format", "Формат")}</span>
					<Seg
						name="subtitles-format"
						value={choice.format}
						options={FORMATS()}
						onChange={(f) => choose({ format: f })}
					/>
				</div>
				<p class="about" data-testid="subtitles-about">
					{format?.about}
				</p>
				{langs.length > 0 && (
					<div class="row">
						<span>{t("Language", "Язык")}</span>
						<Seg
							name="subtitles-lang"
							value={langs.includes(choice.lang) ? choice.lang : "both"}
							options={langs.map((id) => ({
								id,
								label: LANG_LABELS(trackLang)[id],
							}))}
							onChange={(lang) => choose({ lang })}
						/>
					</div>
				)}
				{choice.format === "words" && (
					<div class="row">
						<span>{t("Words", "Слова")}</span>
						<Seg
							name="subtitles-list"
							value={choice.list}
							options={[
								{ id: "all", label: t("All green", "Все зелёные") },
								{ id: "new", label: t("New", "Новые") },
							]}
							onChange={(list) => choose({ list })}
						/>
					</div>
				)}
				<div class="row">
					<span>{t("File", "Файл")}</span>
					<span class="file" data-testid="subtitles-file" title={base}>
						{`${base || "…"}.${fileSuffix(kind, meaningsLang.value, trackLang)}`}
					</span>
				</div>
			</div>
			<div class="actions">
				{note && (
					<span role="status" data-testid="subtitles-note">
						{note}
					</span>
				)}
				<button
					type="button"
					class="primary"
					data-testid="subtitles-button"
					disabled={busy}
					onClick={() => void run()}
				>
					{busy ? t("Building…", "Собираю…") : t("Download", "Скачать")}
				</button>
			</div>
			{error && (
				<p class="warning" data-testid="subtitles-error">
					{error}
				</p>
			)}
		</section>
	);
}
