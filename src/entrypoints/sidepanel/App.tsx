import { useState } from "preact/hooks";
import { Episode } from "./Episode";
import { Settings } from "./Settings";

const TABS = [
	{ id: "episode", label: "Серия" },
	{ id: "settings", label: "Настройки" },
] as const;

type Tab = (typeof TABS)[number]["id"];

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
			{tab === "episode" ? <Episode /> : <Settings />}
		</main>
	);
}
