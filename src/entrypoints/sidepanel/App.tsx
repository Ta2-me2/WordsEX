import { useState } from "preact/hooks";
import { t } from "../../core/i18n";
import { About } from "./About";
import { BridgeProbe } from "./BridgeProbe";
import { Episode } from "./Episode";
import { Settings } from "./Settings";
import { WebProbe } from "./WebProbe";
import { WordsStatus } from "./WordsStatus";

type Tab = "episode" | "settings";

const TABS = (): { id: Tab; label: string }[] => [
	{ id: "episode", label: t("Episode", "Серия") },
	{ id: "settings", label: t("Settings", "Настройки") },
];

export function App() {
	const [tab, setTab] = useState<Tab>("episode");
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
