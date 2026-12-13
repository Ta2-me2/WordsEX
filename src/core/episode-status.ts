import { effect, type ReadonlySignal } from "@preact/signals";
import { mbText, plural, t, uiLang } from "./i18n";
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
					"нет субтитров на ваших языках — выберите язык видео в панели Words EX",
				)
			: t("no subtitles", "субтитров нет");
	if (subtitles.kind === "broken")
		return t(
			"subtitles unavailable, update the extension",
			"субтитры недоступны, обновите расширение",
		);
	return null;
}

export function subtitlesText(status: EpisodeStatus): string {
	if (!status.enabled)
		return t(
			"Words EX is off in this tab",
			"Words EX выключен на этой вкладке",
		);
	const { subtitles } = status;
	if (subtitles.kind === "waiting")
		return t("looking for subtitles…", "ищем субтитры…");
	if (subtitles.kind !== "track")
		return missingText(subtitles, status.lang) ?? "";
	const [, track = ""] = /:([^:]+)$/.exec(subtitles.trackKey) ?? [];
	return `${subtitles.cues} ${phrases(subtitles.cues)}, ${track}`;
}

/** Подсказка об оригинальной озвучке на изучаемом языке (п. 264); не нужна — `null`. */
export function originalText(
	lang: EpisodeLang | undefined | null,
): string | null {
	if (!lang?.original) return null;
	const name = langName(lang.original, uiLang.value);
	return t(
		`Original audio is available (${name}) — switch to it in the player settings`,
		`Есть оригинальная озвучка (${name}) — переключите её в настройках плеера`,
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
			const done =
				translated >= subtitles.cues ? t(" — done", " — готово") : "";
			const spare = fallback
				? t(
						`, of them by fallback Chrome: ${fallback}`,
						`, из них запасной Chrome: ${fallback}`,
					)
				: "";
			const of = t("of", "из");
			return `${state.by ?? "Chrome"}: ${translated} ${of} ${subtitles.cues}${done}${spare}`;
		}
		case "confirm":
			return t(
				`awaiting your answer: ${state.by}, ${costText(state.cost)}`,
				`ждёт ответа: ${state.by}, ${costText(state.cost)}`,
			);
		case "checking":
			return t("checking…", "проверяем…");
		case "downloading":
			return t(
				`downloading the language pack, ${Math.round(state.progress * 100)}%`,
				`качается языковой пакет, ${Math.round(state.progress * 100)} %`,
			);
		case "needs-download": {
			const pair = state.pair
				? ` (${pairName(state.pair, uiLang.value)}${mbText(state.mb)})`
				: "";
			return t(
				`language pack needed${pair} — press the Words EX button in the player`,
				`нужен языковой пакет${pair} — нажмите кнопку Words EX в плеере`,
			);
		}
		case "unavailable":
			return t("unavailable in this browser", "недоступен в этом браузере");
		case "needs-key":
			if (state.pair) {
				const pair = pairName(state.pair, uiLang.value);
				return t(
					`Chrome doesn’t translate ${pair} — ${state.vendor ?? "provider"} key needed in the Settings tab`,
					`Chrome не переводит ${pair} — нужен ключ ${state.vendor ?? "провайдера"} во вкладке «Настройки»`,
				);
			}
			if (state.setup)
				return t(
					`set up ${state.vendor ?? "the provider"} in the Settings tab`,
					`настройте ${state.vendor ?? "провайдера"} во вкладке «Настройки»`,
				);
			return t(
				`${state.vendor ?? "provider"} key needed in the Settings tab`,
				`нужен ключ ${state.vendor ?? "провайдера"} во вкладке «Настройки»`,
			);
		case "bad-key":
			return t(
				`the ${state.vendor ?? "provider"} key didn’t work`,
				`ключ ${state.vendor ?? "провайдера"} не подошёл`,
			);
	}
}

/** Токены и цена серии по таблице `usage` (F4). */
export function costLine(total: UsageTotal): string {
	if (!total.requests)
		return t(
			"no requests to the paid translator",
			"запросов к платному переводчику не было",
		);
	const cost = total.costUsd.toFixed(4);
	const usd = uiLang.value === "ru" ? cost.replace(".", ",") : cost;
	const n = total.requests;
	return t(
		`${n} ${requests(n)}: in ${thousands(total.tokensIn)}, out ${thousands(total.tokensOut)} tokens, ≈ $${usd}`,
		`${n} ${requests(n)}: вход ${thousands(total.tokensIn)}, выход ${thousands(total.tokensOut)} токенов, ≈ $${usd}`,
	);
}

const thousands = (n: number) =>
	n.toLocaleString(uiLang.value === "ru" ? "ru-RU" : "en-US");

const phrases = (n: number) =>
	plural(n, ["line", "lines"], ["фраза", "фразы", "фраз"]);
const requests = (n: number) =>
	plural(n, ["request", "requests"], ["запрос", "запроса", "запросов"]);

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
