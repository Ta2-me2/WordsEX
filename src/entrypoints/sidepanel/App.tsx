import { useState } from "preact/hooks";
import { AUDIO_SPIKE } from "../../adapters/audio/spike";
import { AudioSpike } from "./AudioSpike";
import { Episode } from "./Episode";
import { Settings } from "./Settings";

type Tab = "episode" | "settings" | "audio";

const TABS: { id: Tab; label: string }[] = [
	{ id: "episode", label: "Серия" },
	{ id: "settings", label: "Настройки" },
	// Этап 21: спайк звука, нет в выпускной сборке.
	...(AUDIO_SPIKE ? [{ id: "audio" as const, label: "Звук" }] : []),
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
			{tab === "settings" && <Settings />}
			{tab === "audio" && <AudioSpike />}
		</main>
	);
}
