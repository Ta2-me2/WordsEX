import { effect, type ReadonlySignal } from "@preact/signals";
import { plural, t, uiLang } from "./i18n";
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

/** Что видно на вкладке для панели «Серия» (F12): субтитры и прогресс перевода. */
export interface EpisodeStatus {
	enabled: boolean;
	subtitles: Subtitles;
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
	},
	send: (status: EpisodeStatus) => void,
) {
	let last = "";
	effect(() => {
		const status: EpisodeStatus = {
			enabled: deps.enabled.value,
			subtitles: deps.subtitles.value,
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

/** Почему субтитров нет (F1): текст для панели и плеера; есть дорожка или ещё ищем — `null`. */
export function missingText(subtitles: Subtitles): string | null {
	if (subtitles.kind === "none") return t("no subtitles", "субтитров нет");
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
	if (subtitles.kind !== "track") return missingText(subtitles) ?? "";
	const [, track = ""] = /:([^:]+)$/.exec(subtitles.trackKey) ?? [];
	return `${subtitles.cues} ${phrases(subtitles.cues)}, ${track}`;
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
		case "needs-download":
			return t(
				"language pack needed — press the Words EX button in the player",
				"нужен языковой пакет — нажмите кнопку Words EX в плеере",
			);
		case "unavailable":
			return t("unavailable in this browser", "недоступен в этом браузере");
		case "needs-key":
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
