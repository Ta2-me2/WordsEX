import { useEffect, useRef, useState } from "preact/hooks";
import { browser } from "#imports";
import {
	MAX_SUBTITLE_BYTES,
	type NearCue,
	type PanelAnswer,
	type PanelCall,
	WEB,
	type WebPanelState,
	webPanelKey,
} from "../../adapters/platforms/web/messages";
import { parseSubtitleFile } from "../../core/formats/parse";
import { decodeSubtitleBytes } from "../../core/formats/text";
import { t } from "../../core/i18n";
import { formatOffset, OFFSET_STEP_MS } from "../../core/offset";
import type { Reject } from "../../core/track-choice";

// Дорожки видео на любом сайте (этап Л5, F15): выбор дорожки, свой файл и сдвиг. Источник живёт в
// главном кадре вкладки; панель говорит с ним через фон и видит его состояние в `storage.session`.

/** Состояние главного кадра вкладки; не сайт или кадра нет — `null`. */
export function useWebPanel(tabId: number | null): WebPanelState | null {
	const [state, setState] = useState<WebPanelState | null>(null);
	useEffect(() => {
		if (tabId === null) {
			setState(null);
			return;
		}
		const key = webPanelKey(tabId);
		const read = () =>
			void browser.storage.session.get(key).then((values) => {
				setState((values[key] as WebPanelState | undefined) ?? null);
			});
		read();
		const onChanged = (changes: Record<string, unknown>) => {
			if (key in changes) read();
		};
		browser.storage.session.onChanged.addListener(onChanged);
		return () => browser.storage.session.onChanged.removeListener(onChanged);
	}, [tabId]);
	return state;
}

const rejectText = (reject: Reject): string =>
	({
		"not-mine": t("not your language", "не ваш язык"),
		forced: t("forced", "форсированные"),
		commentary: t("commentary", "комментарий"),
		short: t("ends early", "кончается рано"),
		empty: t("empty", "пустая"),
	})[reject];

const errorText = (error: string): string =>
	error === "not-subtitles"
		? t("This is not a subtitles file", "Это не файл субтитров")
		: error === "no-video"
			? t("Start the video first", "Сначала запустите видео")
			: error === "too-big"
				? t("The file is too big", "Файл слишком большой")
				: t("The player didn't answer", "Плеер не ответил");

const NEAR_MS = 1000;

export function WebTracks({
	tabId,
	state,
}: {
	tabId: number;
	state: WebPanelState;
}) {
	const [error, setError] = useState("");
	const [near, setNear] = useState<NearCue[] | null>(null);
	const input = useRef<HTMLInputElement>(null);

	const ask = async (body: PanelCall): Promise<PanelAnswer | undefined> => {
		setError("");
		const answer = (await browser.runtime
			.sendMessage({ channel: WEB, op: "panel", tabId, body })
			.catch(() => undefined)) as PanelAnswer | undefined;
		if (!answer?.ok) setError(errorText(answer?.error ?? ""));
		return answer;
	};

	// «Эта реплика звучит сейчас»: реплики вокруг места, пока список открыт.
	const open = near !== null;
	useEffect(() => {
		if (!open) return;
		const load = () =>
			void ask({ call: "near" }).then((answer) => {
				if (answer?.ok && answer.near) setNear(answer.near);
			});
		load();
		const timer = setInterval(load, NEAR_MS);
		return () => clearInterval(timer);
	}, [open, tabId]);

	const onFile = async (file: File | undefined) => {
		if (!file) return;
		if (input.current) input.current.value = "";
		if (file.size > MAX_SUBTITLE_BYTES) return setError(errorText("too-big"));
		const text = decodeSubtitleBytes(await file.arrayBuffer());
		if (!parseSubtitleFile(text)?.cues.length)
			return setError(errorText("not-subtitles"));
		await ask({ call: "file", name: file.name, text });
	};

	const selected =
		state.mode === "file"
			? "file"
			: state.mode === "pick"
				? (state.current ?? "auto")
				: "auto";

	return (
		<section class="web-tracks" data-testid="web-tracks">
			<label class="field">
				{t("Subtitles track", "Дорожка субтитров")}
				<select
					data-testid="web-track-select"
					disabled={!state.ready}
					value={selected}
					onChange={(e) => {
						const value = e.currentTarget.value;
						if (value === "file") return;
						void ask({ call: "pick", hash: value === "auto" ? null : value });
					}}
				>
					<option value="auto">{t("Automatic", "Автовыбор")}</option>
					{state.tracks.map((row) => (
						<option key={row.hash} value={row.hash}>
							{`${row.label} · ${row.cues} · ${row.first}`}
							{row.reject ? ` (${rejectText(row.reject)})` : ""}
						</option>
					))}
					{state.file && (
						<option value="file">
							{t(`File: ${state.file.name}`, `Файл: ${state.file.name}`)}
						</option>
					)}
				</select>
			</label>

			<div class="web-file">
				<button
					type="button"
					data-testid="web-file-button"
					disabled={!state.ready}
					onClick={() => input.current?.click()}
				>
					{t("Subtitles from file…", "Субтитры из файла…")}
				</button>
				<input
					ref={input}
					type="file"
					accept=".srt,.vtt,.ass,.ssa"
					data-testid="web-file-input"
					hidden
					onChange={(e) => void onFile(e.currentTarget.files?.[0])}
				/>
				{state.file && (
					<>
						<span data-testid="web-file">
							{t(
								`${state.file.name}, ${state.file.cues} lines`,
								`${state.file.name}, ${state.file.cues} фраз`,
							)}
						</span>
						<button
							type="button"
							data-testid="web-file-clear"
							onClick={() => void ask({ call: "clear-file" })}
						>
							{t("Remove file", "Убрать файл")}
						</button>
					</>
				)}
			</div>
			{!state.ready && (
				<p class="empty">
					{t("Start the video first", "Сначала запустите видео")}
				</p>
			)}

			{state.current !== null && (
				<>
					<div class="web-offset">
						<span>{t("Timing", "Сдвиг")}</span>
						<button
							type="button"
							data-testid="web-offset-earlier"
							onClick={() =>
								void ask({
									call: "offset",
									ms: state.offsetMs - OFFSET_STEP_MS,
								})
							}
						>
							{t("−0.5 s", "−0,5 с")}
						</button>
						<span class="value" data-testid="web-offset">
							{formatOffset(state.offsetMs)}
						</span>
						<button
							type="button"
							data-testid="web-offset-later"
							onClick={() =>
								void ask({
									call: "offset",
									ms: state.offsetMs + OFFSET_STEP_MS,
								})
							}
						>
							{t("+0.5 s", "+0,5 с")}
						</button>
						{state.offsetMs !== 0 && (
							<button
								type="button"
								data-testid="web-offset-reset"
								onClick={() => void ask({ call: "offset", ms: 0 })}
							>
								{t("Reset", "Сбросить")}
							</button>
						)}
					</div>
					<button
						type="button"
						data-testid="web-align-open"
						onClick={() => setNear(open ? null : [])}
					>
						{t("This line is playing now…", "Эта реплика звучит сейчас…")}
					</button>
					{open && (
						<div class="web-align">
							{near.map((cue) => (
								<button
									key={cue.id}
									type="button"
									class={cue.now ? "now" : undefined}
									data-testid="web-align-cue"
									onClick={() => {
										setNear(null);
										void ask({ call: "align", cueId: cue.id });
									}}
								>
									{cue.text}
								</button>
							))}
						</div>
					)}
				</>
			)}

			{error && (
				<p class="error" data-testid="web-tracks-error">
					{error}
				</p>
			)}
		</section>
	);
}
