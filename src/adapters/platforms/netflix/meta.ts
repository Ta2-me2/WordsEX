import type { VideoMeta } from "../../../core/video";

/** Что видно в блоке названия на панели плеера. */
export interface TitleBlock {
	title: string;
	show?: string;
	season?: number;
	episode?: number;
}

/** Блок названия на панели Netflix. Есть, только пока панель показана (DECISIONS п. 33). */
export const TITLE_BLOCK = '[data-uia="video-title"]';

// `S1:E3` — серия сериала, `E3` — мини-сериал без сезонов. Буквы не сверяем: интерфейс бывает не английским.
const SEASON_EPISODE = /^[^\d:]*(\d+)\s*:\s*[^\d:]*(\d+)$/;
const EPISODE = /^[^\d:]*(\d+)$/;

/**
 * Метаданные из DOM — запасной путь (SPEC F1). Серия: `<h4>Сериал</h4><span>S1:E3</span><span>Название серии</span>`.
 * Фильм — только название.
 */
export function parseTitleBlock(el: Element | null): TitleBlock | null {
	if (!el) return null;
	const heading = el.querySelector("h4")?.textContent?.trim();
	const spans = [...el.querySelectorAll("span")]
		.map((span) => span.textContent?.trim() ?? "")
		.filter(Boolean);
	const code = spans[0] ?? "";
	const both = SEASON_EPISODE.exec(code);
	const only = both ? null : EPISODE.exec(code);
	if (heading && (both || only)) {
		const block: TitleBlock = {
			show: heading,
			episode: Number(both ? both[2] : only?.[1]),
			title: spans[1] ?? "",
		};
		if (both) block.season = Number(both[1]);
		return block;
	}
	const title = heading ?? el.textContent?.trim();
	return title ? { title } : null;
}

interface PlayerEpisode {
	id?: number;
	episodeId?: number;
	seq?: number;
	title?: string;
}

interface PlayerVideo {
	type?: string;
	title?: string;
	currentEpisode?: number;
	hiddenEpisodeNumbers?: boolean;
	seasons?: { seq?: number; episodes?: PlayerEpisode[] }[];
}

/**
 * Метаданные из ответа плеера — основной путь (SPEC F1, разведка 5a):
 * `playerApp.getState().videoPlayer.videoMetadata[videoId]._metadataObject.video`.
 * Фильм — `type: "movie"`, `title`. Сериал — `type: "show"`, `title` сериала, `currentEpisode`,
 * а сезон и серия — по `seasons[].episodes[]`. Не нашли серию — только сериал, номер добавит DOM.
 */
export function parsePlayerMeta(entry: unknown): TitleBlock | null {
	const video = (entry as { _metadataObject?: { video?: PlayerVideo } } | null)
		?._metadataObject?.video;
	const title = video?.title?.trim();
	if (!video || !title) return null;
	if (video.type !== "show") return { title };
	for (const season of video.seasons ?? []) {
		const episode = season.episodes?.find(
			(e) => (e.id ?? e.episodeId) === video.currentEpisode,
		);
		if (!episode) continue;
		const block: TitleBlock = {
			show: title,
			title: episode.title?.trim() ?? "",
		};
		// У документалок номера серий скрыты: колода тогда — без них.
		if (!video.hiddenEpisodeNumbers && episode.seq !== undefined) {
			block.episode = episode.seq;
			if (season.seq !== undefined) block.season = season.seq;
		}
		return block;
	}
	return { show: title, title: "" };
}

/** Ответ плеера главнее DOM, DOM дополняет пустое (у многосезонного сериала в панели — `E6` без сезона). */
export function mergeBlocks(
	player: TitleBlock | null,
	dom: TitleBlock | null,
): TitleBlock | null {
	if (!player) return dom;
	if (!dom || (dom.show ?? null) !== (player.show ?? null)) return player;
	const merged: TitleBlock = { ...dom };
	for (const [key, value] of Object.entries(player))
		if (value !== undefined && value !== "")
			(merged as unknown as Record<string, unknown>)[key] = value;
	return merged;
}

export function netflixMeta(
	videoId: string,
	block: TitleBlock | null,
	durationMs: number,
): VideoMeta {
	return {
		platform: "netflix",
		videoId,
		title: "",
		...block,
		durationMs: durationMs > 0 ? Math.round(durationMs) : 0,
	};
}
