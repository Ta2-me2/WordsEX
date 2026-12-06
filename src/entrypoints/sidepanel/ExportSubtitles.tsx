import { useEffect, useState } from "preact/hooks";
import { youtubeUrlAt } from "../../adapters/platforms/video-url";
import { saveFile } from "../../adapters/words/download";
import { meaningsLang, t, uiLang } from "../../core/i18n";
import { langName } from "../../core/languages";
import {
	exportSubtitles,
	fileSuffix,
	type SubtitleKind,
} from "../../core/subtitles";
import { fileBase } from "../../core/video";
import { createDbClient } from "../../db/messages";

const db = createDbClient();

type Format = "srt" | "md" | "txt" | "words";
type Lang = "en" | "en-ru" | "ru";
type List = "all" | "new";

interface Choice {
	format: Format;
	lang: Lang;
	list: List;
}

const DEFAULT_CHOICE: Choice = { format: "srt", lang: "en-ru", list: "all" };
const CHOICE_KEY = "words-ex:subtitles-export";

/** Языки формата: у SRT перевода отдельно нет, у Markdown и списка слов выбора нет. */
const LANGS: Record<Format, readonly Lang[]> = {
	srt: ["en", "en-ru"],
	md: [],
	txt: ["en", "en-ru", "ru"],
	words: [],
};

export function kindOf({ format, lang, list }: Choice): SubtitleKind {
	if (format === "md") return "md";
	if (format === "words") return list === "new" ? "words-new" : "words-all";
	const langs = LANGS[format];
	const pick = langs.includes(lang) ? lang : "en-ru";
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

// «Перевод» — на языке значений (27h, Я4a-2): простой английский или язык значений по имени.
const LANG_LABELS = (): Record<Lang, string> => ({
	en: t("Original", "Оригинал"),
	"en-ru": t("Both", "Оба"),
	ru:
		meaningsLang.value === "en"
			? t("Simple English", "Простой английский")
			: langName(meaningsLang.value, uiLang.value),
});

function readChoice(): Choice {
	try {
		const raw = JSON.parse(localStorage.getItem(CHOICE_KEY) ?? "null");
		return { ...DEFAULT_CHOICE, ...(raw ?? {}) };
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
}: {
	videoKey: string;
	/** Растёт после правки названия (Л6): имя файла перечитывается. */
	revision?: number;
}) {
	const [choice, setChoice] = useState<Choice>(readChoice);
	const [base, setBase] = useState("");
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState("");
	const [error, setError] = useState("");

	useEffect(() => {
		void db.getVideo(videoKey).then((video) => {
			setBase(video ? fileBase(video) : "");
		});
	}, [videoKey, revision]);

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
							value={langs.includes(choice.lang) ? choice.lang : "en-ru"}
							options={langs.map((id) => ({ id, label: LANG_LABELS()[id] }))}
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
						{`${base || "…"}.${fileSuffix(kind, meaningsLang.value)}`}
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
