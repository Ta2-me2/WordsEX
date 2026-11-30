import { useEffect, useState } from "preact/hooks";
import { browser } from "#imports";
import { isExcluded, isWebHost } from "../../adapters/platforms/web/detect";
import { type EnableAnswer, WEB } from "../../adapters/platforms/web/messages";
import { hostOf } from "../../adapters/platforms/web/sites";
import { t } from "../../core/i18n";
import { activeTabId } from "./Episode";
import { ALL_SITES, useSites } from "./sites-state";

/**
 * «Words EX on this site» (F15, этап Л3): первое включение любого сайта. Право `<all_urls>` просится
 * один раз, по клику; сайт запоминается, дальше скрипт идёт в него сам. YouTube и Netflix работают
 * без этого. У включённого сайта — «Turn off here» (Л8): из включённых в исключения.
 */
export function WebSite() {
	const [tabId, setTabId] = useState<number | null>(null);
	const [url, setUrl] = useState<string | undefined>();
	const lists = useSites();
	// Хост, который только что выключили: страница ещё живёт с прежним скриптом.
	const [turnedOff, setTurnedOff] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		const follow = async () => {
			const id = await activeTabId();
			setTabId(id);
			if (id === null) return setUrl(undefined);
			setUrl((await browser.tabs.get(id).catch(() => undefined))?.url);
		};
		void follow();
		browser.tabs.onActivated.addListener(follow);
		browser.tabs.onUpdated.addListener(follow);
		return () => {
			browser.tabs.onActivated.removeListener(follow);
			browser.tabs.onUpdated.removeListener(follow);
		};
	}, []);

	const host = hostOf(url);
	// Адрес неизвестен (нет права) — кнопку показываем: ответ фона скажет, что не так.
	if (url && (!/^https?:/.test(url) || !isWebHost(host))) return null;
	const disable = async () => {
		setBusy(true);
		setError("");
		try {
			const answer = (await browser.runtime.sendMessage({
				channel: WEB,
				op: "disable",
				host,
			})) as { ok: boolean } | undefined;
			if (answer?.ok) setTurnedOff(host);
			else
				setError(
					t("Couldn't turn off Words EX here", "Не удалось выключить Words EX"),
				);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	if (host && lists?.sites.includes(host))
		return (
			<div class="web-site">
				<p class="empty" data-testid="web-site-on">
					{t(`Words EX is on for ${host}`, `Words EX включён на ${host}`)}
				</p>
				<button
					type="button"
					data-testid="web-site-off"
					disabled={busy}
					title={t(
						"Takes effect after the page is reloaded",
						"Подействует после перезагрузки страницы",
					)}
					onClick={() => void disable()}
				>
					{t("Turn off here", "Выключить здесь")}
				</button>
				{error && (
					<p class="error" data-testid="web-site-error">
						{error}
					</p>
				)}
			</div>
		);

	const enable = async () => {
		// Право просим первой строкой, до любого `await`: иначе пропадёт жест пользователя.
		const asked = browser.permissions.request(ALL_SITES);
		setBusy(true);
		setError("");
		try {
			if (!(await asked)) {
				setError(t("Permission not granted", "Право не выдано"));
				return;
			}
			if (tabId === null) {
				setError(t("No active tab", "Нет активной вкладки"));
				return;
			}
			const answer = (await browser.runtime.sendMessage({
				channel: WEB,
				op: "enable",
				tabId,
			})) as EnableAnswer | undefined;
			if (answer?.ok) {
				setTurnedOff("");
				return;
			}
			setError(
				answer?.error === "youtube-netflix"
					? t(
							"Words EX works on YouTube and Netflix by itself",
							"На YouTube и Netflix Words EX работает сам",
						)
					: answer?.error === "not-web"
						? t(
								"Words EX can't work on this page",
								"На этой странице Words EX работать не может",
							)
						: t(
								"Couldn't turn on Words EX here",
								"Не удалось включить Words EX",
							),
			);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div class="web-site">
			<button
				type="button"
				data-testid="web-site-enable"
				disabled={busy}
				onClick={() => void enable()}
			>
				{t("Words EX on this site", "Words EX на этом сайте")}
			</button>
			{host && lists && isExcluded(host, lists.excluded) && (
				<p class="empty" data-testid="web-site-excluded">
					{t("Excluded", "Исключён")}
					{turnedOff === host &&
						t(
							" · takes effect after the page is reloaded",
							" · подействует после перезагрузки страницы",
						)}
				</p>
			)}
			{error && (
				<p class="error" data-testid="web-site-error">
					{error}
				</p>
			)}
		</div>
	);
}
