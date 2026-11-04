import { useState } from "preact/hooks";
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
				</>
			)}
		</main>
	);
}
