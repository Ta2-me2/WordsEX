import { useEffect, useState } from "preact/hooks";
import { browser } from "#imports";
import { tabStatusKey } from "../../adapters/tab-status";
import {
	costLine,
	type EpisodeStatus,
	subtitlesText,
	translationText,
	videoTitle,
} from "../../core/episode-status";
import type { UsageTotal } from "../../core/usage";
import { createDbClient } from "../../db/messages";

// Вкладка, чей статус показываем: активная в окне панели. `?tab=` — для E2E: там панель
// открыта отдельной вкладкой и активна сама.
async function activeTabId(): Promise<number | null> {
	const forced = Number(new URLSearchParams(location.search).get("tab"));
	if (forced) return forced;
	const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
	return tab?.id ?? null;
}

const db = createDbClient();

/** «Серия» (F12): видео активной вкладки, субтитры, прогресс перевода, токены и цена. */
export function Episode() {
	const [tabId, setTabId] = useState<number | null>(null);
	const [status, setStatus] = useState<EpisodeStatus | null>(null);
	const [title, setTitle] = useState("");
	const [usage, setUsage] = useState<UsageTotal | null>(null);
	// Растёт при каждой записи в `storage.session`: новый статус или новая строка `usage`.
	const [tick, setTick] = useState(0);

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

	const videoKey =
		status?.subtitles.kind === "track" ? status.subtitles.videoKey : null;
	useEffect(() => {
		if (!videoKey) {
			setTitle("");
			setUsage(null);
			return;
		}
		void db.getVideo(videoKey).then((v) => setTitle(v ? videoTitle(v) : ""));
		void db.usageOf(videoKey).then(setUsage);
	}, [videoKey, tick]);

	if (!status)
		return (
			<p class="empty" data-testid="episode-empty">
				Откройте видео на YouTube или Netflix и включите Words EX кнопкой в
				плеере.
			</p>
		);
	const translation = translationText(status);
	return (
		<section class="episode" data-testid="episode">
			{title && <h2 data-testid="episode-title">{title}</h2>}
			<dl>
				<dt>Субтитры</dt>
				<dd data-testid="episode-subtitles">{subtitlesText(status)}</dd>
				{translation && (
					<>
						<dt>Перевод</dt>
						<dd data-testid="episode-translation">{translation}</dd>
					</>
				)}
				{usage && (
					<>
						<dt>Стоимость</dt>
						<dd data-testid="episode-cost">{costLine(usage)}</dd>
					</>
				)}
			</dl>
			<p class="empty">Слова и дневник серии — этапы 17–18.</p>
		</section>
	);
}
