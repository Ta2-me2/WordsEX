import { useState } from "preact/hooks";
import { BridgeProbe } from "./BridgeProbe";
import { Episode } from "./Episode";
import { Settings } from "./Settings";
import { WordsImport } from "./WordsImport";

type Tab = "episode" | "settings";

const TABS: { id: Tab; label: string }[] = [
	{ id: "episode", label: "Серия" },
	{ id: "settings", label: "Настройки" },
];

export function App() {
	const [tab, setTab] = useState<Tab>("episode");
	return (
		<main>
			<h1>Words EX</h1>
			<div class="tabs" role="tablist">
				{TABS.map((t) => (
					<button
						key={t.id}
						type="button"
						role="tab"
						aria-selected={tab === t.id}
						onClick={() => setTab(t.id)}
					>
						{t.label}
					</button>
				))}
			</div>
			{tab === "episode" && <Episode />}
			{tab === "settings" && (
				<>
					<Settings />
					<WordsImport />
					{(import.meta.env.DEV || import.meta.env.WXT_E2E) && <BridgeProbe />}
				</>
			)}
		</main>
	);
}
