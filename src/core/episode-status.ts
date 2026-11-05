import { effect, type ReadonlySignal } from "@preact/signals";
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
	if (subtitles.kind === "none") return "субтитров нет";
	if (subtitles.kind === "broken")
		return "субтитры недоступны, обновите расширение";
	return null;
}

export function subtitlesText(status: EpisodeStatus): string {
	if (!status.enabled) return "Words EX выключен на этой вкладке";
	const { subtitles } = status;
	if (subtitles.kind === "waiting") return "ищем субтитры…";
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
			const done = translated >= subtitles.cues ? " — готово" : "";
			const spare = fallback ? `, из них запасной Chrome: ${fallback}` : "";
			return `${state.by ?? "Chrome"}: ${translated} из ${subtitles.cues}${done}${spare}`;
		}
		case "confirm":
			return `ждёт ответа: ${state.by}, ${costText(state.cost)}`;
		case "checking":
			return "проверяем…";
		case "downloading":
			return `качается языковой пакет, ${Math.round(state.progress * 100)} %`;
		case "needs-download":
			return "нужен языковой пакет — нажмите кнопку Words EX в плеере";
		case "unavailable":
			return "недоступен в этом браузере";
		case "needs-key":
			return `нужен ключ ${state.vendor ?? "провайдера"} во вкладке «Настройки»`;
		case "bad-key":
			return `ключ ${state.vendor ?? "провайдера"} не подошёл`;
	}
}

/** Токены и цена серии по таблице `usage` (F4). */
export function costLine(total: UsageTotal): string {
	if (!total.requests) return "запросов к платному переводчику не было";
	const usd = total.costUsd.toFixed(4).replace(".", ",");
	return `${total.requests} ${requests(total.requests)}: вход ${thousands(total.tokensIn)}, выход ${thousands(total.tokensOut)} токенов, ≈ $${usd}`;
}

const thousands = (n: number) => n.toLocaleString("ru-RU");

// Русские окончания: 1 фраза, 2 фразы, 5 фраз.
const plural = (n: number, one: string, few: string, many: string) => {
	const d = n % 10;
	const dd = n % 100;
	if (d === 1 && dd !== 11) return one;
	if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return few;
	return many;
};
const phrases = (n: number) => plural(n, "фраза", "фразы", "фраз");
const requests = (n: number) => plural(n, "запрос", "запроса", "запросов");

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
