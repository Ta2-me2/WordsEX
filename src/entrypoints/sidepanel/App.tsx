import { useEffect, useState } from "preact/hooks";
import { browser } from "#imports";
import { t } from "../../core/i18n";
import { PANEL_KEY, type PanelState } from "../../core/panel-state";
import { About } from "./About";
import { BridgeProbe } from "./BridgeProbe";
import { Episode } from "./Episode";
import { Settings } from "./Settings";
import { WebProbe } from "./WebProbe";
import { WordsStatus } from "./WordsStatus";

type Tab = PanelState["tab"];

const TABS = (): { id: Tab; label: string }[] => [
	{ id: "episode", label: t("Episode") },
	{ id: "settings", label: t("Settings") },
];

export function App() {
	const [tab, setTab] = useState<Tab>("episode");
	// Знакомство (этап 37) узнаёт отсюда, что панель открыли и нашли «Настройки».
	useEffect(() => {
		const state: PanelState = { tab, at: Date.now() };
		void browser.storage.session.set({ [PANEL_KEY]: state });
	}, [tab]);
	return (
		<main>
			{/* Имя и логотип рисует заголовок боковой панели Chrome: своего заголовка нет (27g). */}
			<div class="tabs" role="tablist">
				{TABS().map((item) => (
					<button
						key={item.id}
						type="button"
						role="tab"
						aria-selected={tab === item.id}
						onClick={() => setTab(item.id)}
					>
						{item.label}
					</button>
				))}
			</div>
			{tab === "episode" && <Episode />}
			{tab === "settings" && (
				<>
					<Settings />
					<WordsStatus />
					<About />
					{(import.meta.env.DEV || import.meta.env.WXT_E2E) && (
						<>
							<WebProbe />
							<BridgeProbe />
						</>
					)}
				</>
			)}
		</main>
	);
}
