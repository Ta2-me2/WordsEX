import { useEffect, useState } from "preact/hooks";
import { browser } from "#imports";
import { isWebHost } from "../../adapters/platforms/web/detect";
import {
	type EnableAnswer,
	SITES_KEY,
	WEB,
} from "../../adapters/platforms/web/messages";
import { t } from "../../core/i18n";
import { activeTabId } from "./Episode";

const hostOf = (url: string | undefined) => {
	try {
		return url ? new URL(url).hostname : "";
	} catch {
		return "";
	}
};

/**
 * «Words EX on this site» (F15, этап Л3): первое включение любого сайта. Право `<all_urls>` просится
 * один раз, по клику; сайт запоминается, дальше скрипт идёт в него сам. YouTube и Netflix работают
 * без этого.
 */
export function WebSite() {
	const [tabId, setTabId] = useState<number | null>(null);
	const [url, setUrl] = useState<string | undefined>();
	const [sites, setSites] = useState<string[]>([]);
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

	useEffect(() => {
		const read = () =>
			void browser.storage.local.get(SITES_KEY).then((stored) => {
				const list = stored[SITES_KEY];
				setSites(Array.isArray(list) ? (list as string[]) : []);
			});
		read();
		const onChanged = (changes: Record<string, unknown>) => {
			if (SITES_KEY in changes) read();
		};
		browser.storage.local.onChanged.addListener(onChanged);
		return () => browser.storage.local.onChanged.removeListener(onChanged);
	}, []);

	const host = hostOf(url);
	// Адрес неизвестен (нет права) — кнопку показываем: ответ фона скажет, что не так.
	if (url && (!/^https?:/.test(url) || !isWebHost(host))) return null;
	if (host && sites.includes(host))
		return (
			<p class="empty" data-testid="web-site-on">
				{t(`Words EX is on for ${host}`, `Words EX включён на ${host}`)}
			</p>
		);

	const enable = async () => {
		// Право просим первой строкой, до любого `await`: иначе пропадёт жест пользователя.
		const asked = browser.permissions.request({ origins: ["<all_urls>"] });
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
			if (answer?.ok) return;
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
			{error && (
				<p class="error" data-testid="web-site-error">
					{error}
				</p>
			)}
		</div>
	);
}
