import { browser } from "#imports";
import { audioPlan } from "../../core/audio-plan";
import { createAudioPrompt } from "../../core/audio-prompt";
import type { WordRow } from "../../core/collection";
import type { Cue } from "../../core/cues";
import type { PeekRow } from "../../core/diary";
import type { PlayerControl } from "../../core/ports";
import {
	AUDIO_PROMPT_KEY,
	extensionSettings,
	isAudioPrompt,
	onSettingsChange,
} from "../settings";
import { AUDIO_CHANNEL, type CollectRequest, noRight } from "./collect";
import { declined, openPageRing, servePageRing } from "./page-ring";

type Answer = { ok: boolean; error?: string };

const collect = async (via?: "page"): Promise<Answer> =>
	((await browser.runtime.sendMessage({
		channel: AUDIO_CHANNEL,
		op: "collect",
		...(via && { via }),
	} satisfies CollectRequest)) as Answer | undefined) ?? {
		ok: false,
		error: "no answer",
	};

/**
 * Предложение записать аудио в конце серии (27j) на вкладке: время — по кадрам плеера, реклама —
 * из плеера, настройка — из `chrome.storage.local`, запись — через фон, как «Собрать аудио».
 */
export function attachAudioPrompt(deps: {
	player: PlayerControl;
	video: () => HTMLVideoElement;
	/** Расширение включено на вкладке. */
	enabled: () => boolean;
	context: () => { videoKey?: string; cues: readonly Cue[] };
	/** Сайт показывает свои кнопки конца серии (Netflix). */
	siteEnd?: () => boolean;
	store: {
		wordsOf(videoKey: string): Promise<WordRow[]>;
		peeksOf(videoKey: string): Promise<PeekRow[]>;
	};
	/** Отвечать ли на сообщения сбора (Л6): на любом сайте — только главный кадр. */
	accept?: () => boolean;
}) {
	let on = true;
	let ad = false;
	// Паузу поставили мы (мышь над плашкой): снимаем только её.
	let held = false;
	const settings = extensionSettings();
	const read = () =>
		void settings
			.get(AUDIO_PROMPT_KEY)
			.then((v) => {
				on = isAudioPrompt(v);
			})
			.catch(() => undefined);
	read();
	onSettingsChange([AUDIO_PROMPT_KEY], read);
	deps.player.onAd?.((value) => {
		ad = value;
	});
	const prompt = createAudioPrompt({
		enabled: () => on,
		active: () => deps.enabled() && !ad,
		context: deps.context,
		siteEnd: deps.siteEnd,
		hold: (on, resume = true) => {
			if (on && !deps.player.paused()) {
				deps.player.pause();
				held = true;
			} else if (!on && held) {
				held = false;
				if (resume) deps.player.play();
			}
		},
		durationMs: () => {
			const d = deps.video().duration;
			return Number.isFinite(d) ? d * 1000 : undefined;
		},
		pending: async (videoKey) =>
			audioPlan(
				await deps.store.wordsOf(videoKey),
				await deps.store.peeksOf(videoKey),
			).length,
		// Права на `tabCapture` нет (клавиша не нажата или браузер её не передаёт, как Dia) —
		// просим поделиться вкладкой: нажатие ещё свежее. Отказали — подсказка с клавишей.
		record: async () => {
			const first = await collect();
			if (first.ok || !noRight(first.error ?? "")) return first;
			const opened = await openPageRing();
			if (!opened.ok)
				return declined(opened.error ?? "")
					? first
					: { ok: false, error: opened.error ?? "" };
			return collect("page");
		},
		noRight,
		shortcut: async () =>
			((await browser.runtime.sendMessage({
				channel: AUDIO_CHANNEL,
				op: "shortcut",
			} satisfies CollectRequest)) as string | undefined) ?? "",
	});
	deps.player.onFrame((ms) => prompt.tick(ms));
	servePageRing(deps.accept);
	browser.runtime.onMessage.addListener((msg) => {
		const req = msg as CollectRequest | undefined;
		if (deps.accept && !deps.accept()) return;
		if (req?.channel === AUDIO_CHANNEL && req.op === "collect-result")
			prompt.result(req);
	});
	return prompt;
}
