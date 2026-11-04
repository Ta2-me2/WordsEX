import { useState } from "preact/hooks";
import { probeBridge } from "../../adapters/words/bridge-probe";
import type { BridgeOp } from "../../adapters/words/native-bridge";

type Transport = "send" | "connect";

/** Dev-проба моста к Words (этап М1a): только в `npm run dev` и сборке E2E. */
export function BridgeProbe() {
	const [transport, setTransport] = useState<Transport>("send");
	const [busy, setBusy] = useState(false);
	const [out, setOut] = useState("");
	const [log, setLog] = useState<string[]>([]);

	const run = async (op: BridgeOp, clips?: number) => {
		setBusy(true);
		try {
			const result = await probeBridge({ op, transport, clips });
			setOut(JSON.stringify(result, null, 2));
			const label = op === "push" && clips ? `push ${clips}` : op;
			const status = result.reply.ok ? "ok" : result.reply.code;
			setLog((old) => [
				...old,
				`${label} · ${transport} · ${result.ms} мс · ${status}`,
			]);
		} catch (e) {
			setOut(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	return (
		<section class="bridge-probe" data-testid="bridge-probe">
			<h2>Мост к Words (dev)</h2>
			<select
				data-testid="bridge-transport"
				value={transport}
				onChange={(e) => setTransport(e.currentTarget.value as Transport)}
			>
				<option value="send">sendNativeMessage</option>
				<option value="connect">connectNative</option>
			</select>
			<button
				type="button"
				data-testid="bridge-hello"
				disabled={busy}
				onClick={() => void run("hello")}
			>
				hello
			</button>
			<button
				type="button"
				data-testid="bridge-snapshot"
				disabled={busy}
				onClick={() => void run("snapshot")}
			>
				snapshot
			</button>
			<button
				type="button"
				data-testid="bridge-push"
				disabled={busy}
				onClick={() => void run("push", 0)}
			>
				push
			</button>
			<button
				type="button"
				data-testid="bridge-push-20"
				disabled={busy}
				onClick={() => void run("push", 20)}
			>
				push 20 клипов
			</button>
			<pre data-testid="bridge-out">{out}</pre>
			<ol data-testid="bridge-log">
				{log.map((line, i) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: журнал только растёт
					<li key={i}>{line}</li>
				))}
			</ol>
		</section>
	);
}
