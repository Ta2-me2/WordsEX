import { effect, type ReadonlySignal } from "@preact/signals";
import { intlLang, localDecimal, mbText, plural, t, uiLang } from "./i18n";
import { type LangCode, langName, pairName } from "./languages";
import type { PickReason } from "./track-pick";
import type { PackState, TranslationControl } from "./translate-runner";
import { costText } from "./translation";
import type { UsageTotal } from "./usage";
import type { VideoMeta } from "./video";

/** Субтитры вкладки: ищем, подходящих нет, есть дорожка. */
export type Subtitles =
	| { kind: "waiting" }
	| { kind: "none" }
	// Дорожка есть, но не скачалась (сбой `pot`, F1).
	| { kind: "broken" }
	| { kind: "track"; videoKey: string; trackKey: string; cues: number };

/** Язык видео (F17, Я2a): что выбрано, из чего выбирать и почему. */
export interface EpisodeLang {
	/** Видео, к которому относится выбор: на нём запоминается язык из панели. */
	videoKey: string;
	/** Язык дорожки по выбору; дорожки нет — `null`. */
	current: LangCode | null;
	/** Языки дорожек видео: изучаемые сверху. */
	options: LangCode[];
	/** Выбор в панели; «Авто» — `null`. */
	chosen: LangCode | null;
	reason: PickReason;
	/** Оригинальная озвучка на изучаемом языке, а звучит другая: подсказка переключить. */
	original?: LangCode;
}

/** Что видно на вкладке для панели «Серия» (F12): субтитры и прогресс перевода. */
export interface EpisodeStatus {
	enabled: boolean;
	subtitles: Subtitles;
	/** Язык видео; площадка его ещё не знает (Я2b) — поля нет. */
	lang?: EpisodeLang;
	translation: PackState;
	translated: number;
	/** Из них переведено запасным Chrome (F4). */
	fallback: number;
}

/** Шлёт статус при каждом изменении: включили, пришла дорожка, легла пачка перевода. */
export function watchEpisode(
	deps: {
		enabled: ReadonlySignal<boolean>;
		subtitles: ReadonlySignal<Subtitles>;
		translation: Pick<TranslationControl, "status" | "translations">;
		lang?: ReadonlySignal<EpisodeLang | null>;
	},
	send: (status: EpisodeStatus) => void,
) {
	let last = "";
	effect(() => {
		const lang = deps.lang?.value;
		const status: EpisodeStatus = {
			enabled: deps.enabled.value,
			subtitles: deps.subtitles.value,
			...(lang && { lang }),
			translation: deps.translation.status.value,
			translated: deps.translation.translations.value.size,
			fallback: [...deps.translation.translations.value.values()].filter(
				(t) => t.fallback,
			).length,
		};
		const json = JSON.stringify(status);
		if (json === last) return;
		last = json;
		send(status);
	});
}

/** У видео есть субтитры, но не на изучаемых языках (F17): их можно выбрать в панели. */
const otherLangsOnly = (lang: EpisodeLang | undefined | null) =>
	!!lang?.options.length &&
	(lang.reason === "not-mine" || lang.reason === "no-tracks");

/** Почему субтитров нет (F1): текст для панели и плеера; есть дорожка или ещё ищем — `null`. */
export function missingText(
	subtitles: Subtitles,
	lang?: EpisodeLang | null,
): string | null {
	if (subtitles.kind === "none")
		return otherLangsOnly(lang)
			? t(
					"no subtitles in your languages — pick the video language in the Words EX panel",
				)
			: t("no subtitles");
	if (subtitles.kind === "broken")
		return t("subtitles unavailable, update the extension");
	return null;
}

export function subtitlesText(status: EpisodeStatus): string {
	if (!status.enabled) return t("Words EX is off in this tab");
	const { subtitles } = status;
	if (subtitles.kind === "waiting") return t("looking for subtitles…");
	if (subtitles.kind !== "track")
		return missingText(subtitles, status.lang) ?? "";
	const [, track = ""] = /:([^:]+)$/.exec(subtitles.trackKey) ?? [];
	return plural(subtitles.cues, "{n} line, {track}", "{n} lines, {track}", {
		track,
	});
}

/** Подсказка об оригинальной озвучке на изучаемом языке (п. 264); не нужна — `null`. */
export function originalText(
	lang: EpisodeLang | undefined | null,
): string | null {
	if (!lang?.original) return null;
	const name = langName(lang.original, uiLang.value);
	return t(
		"Original audio is available ({name}) — switch to it in the player settings",
		{ name },
	);
}

/**
 * Сообщения о субтитрах поверх плеера (F1, п. 264): на каждое изменение — тексты, что сказать сейчас.
 * Одно и то же на видео — один раз, пока не появилась дорожка (Я10a). «Субтитров нет», когда выбор
 * языка уже нашёл дорожку, — прежнее состояние, ещё до смены озвучки (Н2): молчим. Подсказка об
 * оригинале — тоже раз на видео; оба сообщения идут друг за другом (Н1). `reset` — EX выключили.
 */
export function playerNotices(): ((
	subtitles: Subtitles,
	lang: EpisodeLang | null | undefined,
) => string[]) & { reset(): void } {
	let missing: string | null = null;
	let hinted: string | null = null;
	const next = (subtitles: Subtitles, lang: EpisodeLang | null | undefined) => {
		const out: string[] = [];
		const video = lang?.videoKey ?? "";
		if (subtitles.kind === "track") missing = null;
		const stale = subtitles.kind === "none" && !!lang?.current;
		const text = stale ? null : missingText(subtitles, lang);
		if (text && `${video}:${text}` !== missing) {
			missing = `${video}:${text}`;
			out.push(text);
		}
		const hint = originalText(lang);
		if (hint && `${video}:${hint}` !== hinted) {
			hinted = `${video}:${hint}`;
			out.push(hint);
		}
		return out;
	};
	return Object.assign(next, {
		reset() {
			missing = null;
			hinted = null;
		},
	});
}

/** Прогресс перевода (F4): кто переводит и сколько готово, или почему не переводит. */
export function translationText(status: EpisodeStatus): string | null {
	const { subtitles, translation: state, translated, fallback } = status;
	if (!status.enabled || subtitles.kind !== "track") return null;
	switch (state.kind) {
		case "ready": {
			const done = translated >= subtitles.cues ? t(" — done") : "";
			const spare = fallback
				? t(", of them by fallback Chrome: {fallback}", { fallback })
				: "";
			const progress = t("{by}: {translated} of {cues}", {
				by: state.by ?? "Chrome",
				translated,
				cues: subtitles.cues,
			});
			return `${progress}${done}${spare}`;
		}
		case "confirm":
			return t("awaiting your answer: {by}, {cost}", {
				by: state.by,
				cost: costText(state.cost),
			});
		case "checking":
			return t("checking…");
		case "downloading":
			return t("downloading the language pack, {pct}%", {
				pct: Math.round(state.progress * 100),
			});
		case "needs-download": {
			const pair = state.pair
				? ` (${pairName(state.pair, uiLang.value)}${mbText(state.mb)})`
				: "";
			return t(
				"language pack needed{pair} — press the Words EX button in the player",
				{ pair },
			);
		}
		case "unavailable":
			return t("unavailable in this browser");
		case "needs-key":
			if (state.pair) {
				const pair = pairName(state.pair, uiLang.value);
				return t(
					"Chrome doesn’t translate {pair} — {vendor} key needed in the Settings tab",
					{ pair, vendor: state.vendor ?? t("provider|key") },
				);
			}
			if (state.setup)
				return t("set up {vendor} in the Settings tab", {
					vendor: state.vendor ?? t("the provider|setup"),
				});
			return t("{vendor} key needed in the Settings tab", {
				vendor: state.vendor ?? t("provider|key"),
			});
		case "bad-key":
			return t("the {vendor} key didn’t work", {
				vendor: state.vendor ?? t("provider|key"),
			});
	}
}

/** Токены и цена серии по таблице `usage` (F4). */
export function costLine(total: UsageTotal): string {
	if (!total.requests) return t("no requests to the paid translator");
	return plural(
		total.requests,
		"{n} request: in {tokensIn}, out {tokensOut} tokens, ≈ ${usd}",
		"{n} requests: in {tokensIn}, out {tokensOut} tokens, ≈ ${usd}",
		{
			tokensIn: thousands(total.tokensIn),
			tokensOut: thousands(total.tokensOut),
			usd: localDecimal(total.costUsd.toFixed(4)),
		},
	);
}

const thousands = (n: number) => n.toLocaleString(intlLang());

/** Заголовок серии: «Сериал · S01E02 · Название», YouTube — «Канал › Название». */
export function videoTitle(video: VideoMeta): string {
	const { show, season, episode, channel, title } = video;
	if (show) {
		const code =
			episode !== undefined
				? `${season !== undefined ? `S${pad(season)}` : ""}E${pad(episode)}`
				: "";
		return [show, code, title].filter(Boolean).join(" · ");
	}
	return channel ? `${channel} › ${title}` : title;
}

const pad = (n: number) => String(n).padStart(2, "0");
