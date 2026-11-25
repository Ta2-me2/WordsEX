import { useEffect, useState } from "preact/hooks";
import { browser } from "#imports";
import {
	type FetchResult,
	type ProbeFrame,
	type ProbeMessage,
	type ProbeTab,
	probeKey,
	WEB_PROBE,
} from "../../adapters/platforms/web/probe";
import { activeTabId } from "./Episode";

type Request = ProbeMessage extends infer M
	? M extends unknown
		? Omit<M, "channel">
		: never
	: never;

const ask = <T,>(body: Request) =>
	browser.runtime.sendMessage({ channel: WEB_PROBE, ...body }) as Promise<T>;

const host = (url: string) => {
	try {
		return new URL(url).host;
	} catch {
		return url;
	}
};

const short = (text: string, max: number) =>
	text.length > max ? `${text.slice(0, max)}…` : text;

function summary(frame: ProbeFrame, mainId: number | null): string {
	const formats = [
		...new Set(
			frame.subtitles.map((s) => s.frame?.format ?? s.bg?.format ?? "?"),
		),
	].join(", ");
	const bgOk = frame.subtitles.filter((s) => s.bg?.ok).length;
	const inStream = frame.playlists
		.flatMap((p) => p.bg?.playlist?.subtitles.map((s) => s.name) ?? [])
		.join(", ");
	const lastCaption = frame.captions.at(-1)?.items[0]?.path;
	const seek = frame.seeks.at(-1);
	return [
		`кадр ${frame.frameId}${frame.frameId === mainId ? " ★" : ""}`,
		host(frame.url),
		frame.via,
		`видео ${frame.videos.length}`,
		`субтитры ${frame.subtitles.length} (${formats}, фон ok ${bgOk}/${frame.subtitles.length})`,
		`дорожки ${frame.tracks.length}`,
		`плейлисты ${frame.playlists.length}${inStream ? ` · в потоке: ${inStream}` : ""}`,
		`реплики: ${lastCaption ?? "—"}`,
		`сдвиг ${seek ? (seek.ok ? "✓" : "✗") : "—"}`,
		`плашка ${frame.plate ? "да" : "нет"}`,
	].join(" · ");
}

/** Dev-проба любых сайтов (этап Л1): только в `npm run dev` и сборке E2E. */
export function WebProbe() {
	const [tabId, setTabId] = useState<number | null>(null);
	const [state, setState] = useState<ProbeTab | null>(null);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		if (tabId === null) return;
		const key = probeKey(tabId);
		const read = () =>
			browser.storage.session.get(key).then((stored) => {
				setState((stored[key] as ProbeTab | undefined) ?? null);
			});
		void read();
		const onChanged = (changes: Record<string, unknown>) => {
			if (key in changes) void read();
		};
		browser.storage.session.onChanged.addListener(onChanged);
		return () => browser.storage.session.onChanged.removeListener(onChanged);
	}, [tabId]);

	const run = async () => {
		// Право просим первой строкой, до любого `await`: иначе пропадёт жест пользователя.
		const asked = browser.permissions.request({ origins: ["<all_urls>"] });
		setBusy(true);
		setError("");
		try {
			if (!(await asked)) {
				setError("нет права <all_urls>");
				return;
			}
			const id = await activeTabId();
			if (id === null) {
				setError("нет активной вкладки");
				return;
			}
			setTabId(id);
			const answer = await ask<{ ok: boolean; error?: string }>({
				op: "inject",
				tabId: id,
			});
			if (!answer.ok) setError(answer.error ?? "вставка не удалась");
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	const fetchOther = (url: string) => {
		if (tabId === null) return;
		void ask<FetchResult>({ op: "fetch-other", tabId, url });
	};

	const frames = state ? Object.values(state.frames) : [];
	const main = frames.find((f) => f.frameId === state?.mainFrameId);

	return (
		<section class="bridge-probe" data-testid="web-probe">
			<h2>Любые сайты (dev)</h2>
			<button
				type="button"
				data-testid="web-probe-run"
				disabled={busy}
				onClick={() => void run()}
			>
				Probe this tab
			</button>
			{error && <p data-testid="web-probe-error">{error}</p>}
			{state && (
				<>
					<p>
						вставка: {state.injectedFrames} кадр. за {state.injectMs} мс
						{state.injectError ? ` · ошибка: ${state.injectError}` : ""}
					</p>
					<ol data-testid="web-probe-summary">
						{frames.map((frame) => (
							<li key={frame.frameId}>{summary(frame, state.mainFrameId)}</li>
						))}
					</ol>
					<ul data-testid="web-probe-others">
						{(main?.others ?? []).map((other) => {
							const got = state.extra[other.url];
							return (
								<li key={other.url}>
									{short(other.url, 120)} · {other.bytes} Б{" "}
									<button
										type="button"
										data-testid="web-probe-fetch"
										onClick={() => fetchOther(other.url)}
									>
										скачать
									</button>
									{got && (
										<>
											{" "}
											· {got.format} · {short(got.head, 120)}
										</>
									)}
								</li>
							);
						})}
					</ul>
					<pre data-testid="web-probe-out">
						{JSON.stringify(state, null, 2)}
					</pre>
				</>
			)}
		</section>
	);
}
