import { useEffect, useState } from "preact/hooks";
import { browser } from "#imports";
import { createVideoLangStore } from "../../adapters/platforms/video-langs";
import { tabStatusKey } from "../../adapters/tab-status";
import { dictProgressText } from "../../core/dict-state";
import {
	costLine,
	type EpisodeLang,
	type EpisodeStatus,
	originalText,
	subtitlesText,
	translationText,
	videoTitle,
} from "../../core/episode-status";
import { t, uiLang } from "../../core/i18n";
import { type LangCode, langName, langOfTrackKey } from "../../core/languages";
import type { UsageTotal } from "../../core/usage";
import { createDbClient, dictStateOf } from "../../db/messages";
import type { VideoRow } from "../../db/schema";
import { CollectAudio } from "./CollectAudio";
import { ExportSubtitles } from "./ExportSubtitles";
import { PopupButton } from "./LanguageSheet";
import { Peeks } from "./Peeks";
import { AutoFindAsk } from "./Sites";
import { WebNames } from "./WebNames";
import { WebSite } from "./WebSite";
import { useWebPanel, WebTracks } from "./WebTracks";
import { Words } from "./Words";

// Вкладка, чей статус показываем: активная в окне панели. `?tab=` — для E2E: там панель
// открыта отдельной вкладкой и активна сама.
export async function activeTabId(): Promise<number | null> {
	const forced = Number(new URLSearchParams(location.search).get("tab"));
	if (forced) return forced;
	const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
	return tab?.id ?? null;
}

const db = createDbClient();

// Сколько прошлых серий в выборе: последние открытые сверху (F12).
const RECENT = 20;

/** Словарь языка видео грузится (Я6): строка с прогрессом; готов — строки нет. */
function DictLoading({ lang }: { lang: LangCode | null }) {
	const state = lang && lang !== "en" ? dictStateOf(lang).value : undefined;
	const text = lang && dictProgressText(lang, state);
	if (!text) return null;
	return (
		<>
			<dt>{t("Dictionary", "Словарь")}</dt>
			<dd data-testid="episode-dictionary">{text}</dd>
		</>
	);
}

/** «Серия» (F12): видео активной вкладки, субтитры, прогресс перевода, токены и цена. */
export function Episode() {
	const [tabId, setTabId] = useState<number | null>(null);
	const [status, setStatus] = useState<EpisodeStatus | null>(null);
	const [video, setVideo] = useState<VideoRow | null>(null);
	// Растёт после правки названия (Л6): форма, колода и имя файла перечитываются.
	const [namesRev, setNamesRev] = useState(0);
	const [usage, setUsage] = useState<UsageTotal | null>(null);
	const [recent, setRecent] = useState<VideoRow[]>([]);
	// Выбранная серия; `null` — видео активной вкладки.
	const [picked, setPicked] = useState<string | null>(null);
	// Растёт при каждой записи в `storage.session`: новый статус или новая строка `usage`.
	const [tick, setTick] = useState(0);
	// Дорожки, свой файл и сдвиг видео на любом сайте (Л5).
	const web = useWebPanel(tabId);

	useEffect(() => {
		const follow = () => void activeTabId().then(setTabId);
		follow();
		browser.tabs.onActivated.addListener(follow);
		const changed = () => setTick((n) => n + 1);
		browser.storage.session.onChanged.addListener(changed);
		return () => {
			browser.tabs.onActivated.removeListener(follow);
			browser.storage.session.onChanged.removeListener(changed);
		};
	}, []);

	useEffect(() => {
		if (tabId === null) return;
		const key = tabStatusKey(tabId);
		void browser.storage.session.get(key).then((values) => {
			setStatus((values[key] as EpisodeStatus | undefined) ?? null);
		});
	}, [tabId, tick]);

	const activeKey =
		status?.subtitles.kind === "track" ? status.subtitles.videoKey : null;
	const videoKey = picked ?? activeKey;
	useEffect(() => {
		void db.recentVideos(RECENT).then(setRecent);
	}, [activeKey, tick]);
	useEffect(() => {
		if (!videoKey) {
			setVideo(null);
			setUsage(null);
			return;
		}
		void db.getVideo(videoKey).then(setVideo);
		void db.usageOf(videoKey).then(setUsage);
	}, [videoKey, tick, namesRev]);
	const title = video ? videoTitle(video) : "";
	const onSaved = () => {
		setNamesRev((n) => n + 1);
		setTick((n) => n + 1);
	};

	const live = status && (picked === null || picked === activeKey);
	const translation = live ? translationText(status) : null;
	// «Проиграть»: серия открыта на этой вкладке и расширение включено (F7).
	const replayTab = live && status.enabled ? tabId : null;
	if (!status && !recent.length)
		return (
			<>
				<WebSite />
				<Hint />
			</>
		);
	return (
		<section class="episode" data-testid="episode">
			<WebSite />
			{recent.length > 0 && (
				<label class="field">
					{t("Episode", "Серия")}
					<select
						data-testid="episode-picker"
						value={picked ?? ""}
						onChange={(e) => setPicked(e.currentTarget.value || null)}
					>
						<option value="">
							{t("This tab’s video", "Видео этой вкладки")}
						</option>
						{recent.map((video) => (
							<option key={video.key} value={video.key}>
								{videoTitle(video)}
							</option>
						))}
					</select>
				</label>
			)}
			{title && <h2 data-testid="episode-title">{title}</h2>}
			{video?.platform === "web" && video.key === videoKey && (
				<WebNames
					key={`${video.key}-${namesRev}`}
					video={video}
					onSaved={onSaved}
				/>
			)}
			<dl>
				{live && (
					<>
						<dt>{t("Subtitles", "Субтитры")}</dt>
						<dd data-testid="episode-subtitles">{subtitlesText(status)}</dd>
					</>
				)}
				{live && status.lang && (
					<VideoLang
						lang={status.lang}
						onPicked={() => setTick((n) => n + 1)}
					/>
				)}
				{live && status.subtitles.kind === "track" && (
					<DictLoading lang={langOfTrackKey(status.subtitles.trackKey)} />
				)}
				{translation && (
					<>
						<dt>{t("Translation", "Перевод")}</dt>
						<dd data-testid="episode-translation">{translation}</dd>
					</>
				)}
				{usage && (
					<>
						<dt>{t("Cost", "Стоимость")}</dt>
						<dd data-testid="episode-cost">{costLine(usage)}</dd>
					</>
				)}
			</dl>
			{web && picked === null && tabId !== null && (
				<WebTracks tabId={tabId} state={web} />
			)}
			{videoKey ? (
				<>
					<Words key={videoKey} videoKey={videoKey} />
					<Peeks
						key={`peeks-${videoKey}`}
						videoKey={videoKey}
						replayTab={replayTab}
					/>
					<CollectAudio
						key={`audio-${videoKey}`}
						videoKey={videoKey}
						tabId={live ? tabId : null}
					/>
					<ExportSubtitles
						key={`subtitles-${videoKey}`}
						videoKey={videoKey}
						revision={namesRev}
						shown={
							live && status.subtitles.kind === "track"
								? (langOfTrackKey(status.subtitles.trackKey) ?? undefined)
								: undefined
						}
					/>
				</>
			) : (
				!web && <Hint />
			)}
		</section>
	);
}

const videoLangs = createVideoLangStore(browser.storage.local);

const AUTO = "auto";

/**
 * «Язык видео» (F17, Я2a): язык дорожки и выбор для этого видео — «Авто» или язык одной из
 * дорожек. Выбор запоминается по `videoKey`; вкладка видит его через `storage.local`.
 */
function VideoLang({
	lang,
	onPicked,
}: {
	lang: EpisodeLang;
	onPicked(): void;
}) {
	const ui = uiLang.value;
	const name = (code: LangCode) => langName(code, ui);
	const current = lang.current ? name(lang.current) : t("none", "нет");
	const text = lang.chosen
		? current
		: t(`Auto (${current})`, `Авто (${current})`);
	const pick = (id: LangCode | typeof AUTO) =>
		void videoLangs.set(lang.videoKey, id === AUTO ? null : id).then(onPicked);
	const hint = originalText(lang);
	return (
		<>
			<dt>{t("Video language", "Язык видео")}</dt>
			<dd>
				{lang.options.length ? (
					<PopupButton<LangCode | typeof AUTO>
						label={t("Video language", "Язык видео")}
						testId="video-lang"
						text={text}
						options={[
							{ id: AUTO, label: t("Auto", "Авто") },
							...lang.options.map((id) => ({ id, label: name(id) })),
						]}
						selected={(id) => (id === AUTO ? !lang.chosen : id === lang.chosen)}
						onPick={pick}
					/>
				) : (
					<span data-testid="video-lang">{current}</span>
				)}
				{hint && (
					<p class="footnote" data-testid="video-lang-original">
						{hint}
					</p>
				)}
			</dd>
		</>
	);
}

function Hint() {
	return (
		<>
			<p class="empty" data-testid="episode-empty">
				{t(
					"Open a video on YouTube or Netflix and turn on Words EX with the button in the player, or turn it on for this site.",
					"Откройте видео на YouTube или Netflix и включите Words EX кнопкой в плеере или включите его на этом сайте.",
				)}
			</p>
			<AutoFindAsk />
		</>
	);
}
